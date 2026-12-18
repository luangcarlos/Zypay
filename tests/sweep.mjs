// Importação de carteira externa: todo o USDC vai para a carteira Zypay, gás pago em USDC (CIP-64),
// a chave só assina localmente e só a transação assinada sai para os RPC da Celo.
import assert from 'node:assert/strict';
import { endpoints } from '../payments/rpc.js';
import { externalKey, sweepQuote, signSweep, sweepReceipt, publish, token } from '../payments/celo.js';
import { addressOf } from '../auth/wallet.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';

const keyHex='4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318';
const secret=externalKey('0x'+keyHex);
const from=addressOf(secret), to='0x'+'7'.repeat(40);
const adapter='0x2f25deb3848c207fc8e0c34035b3ba7fc157602b';
const balance=2_500_000n, gasPrice=25_000_000_000n, gas=90000n;
const bodies=[];
let sent=null, receipt=null;
globalThis.fetch=async(url,{body})=>{
  assert.ok(endpoints.includes(url),'só RPC da Celo');
  bodies.push(body);
  const {id,method,params}=JSON.parse(body);
  let result;
  switch (method) {
    case 'eth_chainId': result='0xa4ec'; break;
    case 'eth_call': assert.equal(params[0].to,token); result='0x'+balance.toString(16); break;
    case 'eth_gasPrice': assert.equal(params[0],adapter); result='0x'+gasPrice.toString(16); break;
    case 'eth_maxPriorityFeePerGas': result='0x'+(1_000_000_000n).toString(16); break;
    case 'eth_getTransactionCount': result='0x5'; break;
    case 'eth_estimateGas': assert.equal(params[0].feeCurrency,adapter); assert.equal(params[0].from,from); result='0x'+gas.toString(16); break;
    case 'eth_sendRawTransaction': sent=params[0]; result='0x'+Buffer.from(keccak_256(Buffer.from(sent.slice(2),'hex'))).toString('hex'); break;
    case 'eth_getTransactionByHash': result=receipt?receipt.tx:null; break;
    case 'eth_getTransactionReceipt': result=receipt?receipt.r:null; break;
    default: throw Error(method);
  }
  return Response.json({id,result});
};

assert.throws(()=>externalKey('xyz'),/Chave privada inválida/);
assert.throws(()=>externalKey('0'.repeat(64)),/Chave privada inválida/);
await assert.rejects(sweepQuote(to,to),/própria carteira/);

const q=await sweepQuote(from,to);
const cap=gasPrice+gasPrice/4n, cost=Number((gas*cap+999999999999n)/1000000000000n);
assert.equal(q.cost,cost);
assert.equal(q.amount,Number(balance)-cost);
assert.equal(q.amount+q.cost,Number(balance));

const tx=await signSweep(q,secret);
// Tipo 0x7b (CIP-64) com feeCurrency = adaptador e transfer(to, amount) no contrato USDC.
assert.ok(tx.raw.startsWith('0x7b'));
assert.ok(tx.raw.includes('a9059cbb'+to.slice(2).padStart(64,'0')+q.amount.toString(16).padStart(64,'0')));
assert.ok(tx.raw.includes(adapter.slice(2)));
assert.ok(tx.raw.includes(token.slice(2)));
await publish(tx);
assert.equal(sent,tx.raw);
// Nenhum pedido levou a chave privada.
assert.ok(bodies.every(b=>!b.toLowerCase().includes(keyHex)));

const input='0xa9059cbb'+to.slice(2).padStart(64,'0')+q.amount.toString(16).padStart(64,'0');
const block='0x'+'b'.repeat(64);
receipt={tx:{hash:tx.hash,blockHash:block,blockNumber:'0x10',transactionIndex:'0x0',from:from.toLowerCase(),to:token,input,
  feeCurrency:adapter,nonce:'0x5',value:'0x0',chainId:'0xa4ec',type:'0x7b'},
  r:{transactionHash:tx.hash,blockHash:block,blockNumber:'0x10',transactionIndex:'0x0',status:'0x1',from:from.toLowerCase(),to:token,logs:[]}};
assert.equal(await sweepReceipt(q,tx.hash,{tries:2,wait:1}),true);
receipt.tx.input=input.replace(/.$/,'0');
await assert.rejects(sweepReceipt(q,tx.hash,{tries:2,wait:1}),/não corresponde/);
console.log('sweep ok', q.amount, q.cost);
