import assert from 'node:assert/strict';
import { getPublicKey, recoverPublicKeyAsync, utils } from '../auth/vendor/secp256k1/index.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';
import { addressOf } from '../auth/wallet.js';
import { newIdentity } from '../p2p/protocol.js';
import { signed, validateBlock, validateReport, offender } from '../payments/journal.js';
import { capacity, liquidityShortage, pageOf, candidates, fairOffer, commissionAddress, convert, crc, digest, fee, invoiceCode, parseInvoice, pixCode, units } from '../payments/rules.js';
import { quote, signStep, token, confirmed } from '../payments/celo.js';

assert.equal(units('0,000001'),1);
assert.equal(units('18,99',2),1899);
for (const bad of ['1e4','0','-1','0.0000001','3.1.2','Infinity','1,2.3']) assert.throws(()=>units(bad));
assert.equal(convert(1000,5000000),2000000);
assert.equal(convert(1,3000000),3334);
assert.equal(fee(1000000),5000);
assert.equal(fee(201),2);
const offer={qty:2000000,price:5000000,side:'Venda',expires:10,id:'a'};
assert.deepEqual(candidates([{...offer,qty:1999999},{...offer,price:6000000},offer,
  {...offer,expires:1},{...offer,side:'Compra'},{...offer,node:'banned'}],'Venda',1000,new Set(['banned']),2)
  .map(o=>o.price),[5000000,6000000]);
// Pagar PIX: o mediador compra USDC; o cliente começa pelo maior preço de compra (envia menos USDC).
assert.deepEqual(candidates([{...offer,qty:5000000,side:'Compra',price:4000000,id:'b'},{...offer,qty:5000000,side:'Compra',price:4800000,id:'c'}],
  'Compra',1000,new Set(),2).map(o=>o.price),[4800000,4000000]);
// Faixa de preço justo (25%): compra muito abaixo ou venda muito acima da cotação externa fica de fora.
assert.equal(fairOffer({side:'Compra',price:3700000},5000000),false);
assert.equal(fairOffer({side:'Compra',price:3800000},5000000),true);
assert.equal(fairOffer({side:'Venda',price:6300000},5000000),false);
assert.equal(fairOffer({side:'Venda',price:6250000},5000000),true);
assert.equal(fairOffer({side:'Venda',price:9000000},undefined),true);
const inv={id:crypto.randomUUID(),node:'a'.repeat(64),gross:1000000,expires:Date.now()+60000,to:commissionAddress};
assert.deepEqual(parseInvoice(invoiceCode(inv)),inv);
assert.throws(()=>parseInvoice(invoiceCode({...inv,expires:Date.now()-1})));
assert.throws(()=>parseInvoice(invoiceCode(inv)+'.x'));
const base='00020126360014BR.GOV.BCB.PIX0114teste@mail.com520400005303986540510.005802BR5905LOJAS6009SAO PAULO62070503***6304';
assert.equal(pixCode(base+crc(base)).cents,1000);
assert.throws(()=>pixCode(base.replace('10.00','11.00')+crc(base)));
assert.throws(()=>pixCode('teste@mail.com'));
// Liquidez: a maior oferta única, limitada pelo teto do mediador; ofertas nunca se somam.
const pool=[{...offer,node:'x'},{...offer,qty:5000000,node:'y'},{...offer,qty:9000000,node:'banned'},{...offer,qty:7000000,expires:1,node:'z'}];
assert.equal(capacity(pool,'Venda',new Set(['banned']),()=>Infinity,2),2500);
assert.equal(capacity(pool,'Venda',new Set(['banned']),o=>o.node==='y'?1500:Infinity,2),1500);
assert.equal(capacity(pool,'Compra',new Set(),()=>Infinity,2),0);
assert.match(liquidityShortage(2500),/R\$\s?25,00/);
assert.match(liquidityShortage(0),/Sem liquidez/);
const many=Array.from({length:23},(_,i)=>i);
assert.deepEqual(pageOf(many,0,10),{page:0,pages:3,items:many.slice(0,10)});
assert.deepEqual(pageOf(many,2,10).items,[20,21,22]);
assert.equal(pageOf(many,9,10).page,2);
assert.deepEqual(pageOf([],3,10),{page:0,pages:1,items:[]});
console.log('OK precisão, taxas, ofertas integrais, validade, PIX Copia e Cola e CRC');

const [a,b]=await Promise.all([newIdentity(),newIdentity()]);
const receipt={id:inv.id,type:'receipt',node:a.id,other:b.id,hash:await digest('pagamento'),prev:'0'.repeat(64)};
const first=await signed(a,receipt);
const second=await signed(b,{...receipt,node:b.id,other:a.id});
const block=[first,second];
assert.match(await validateBlock(block),/^[a-f0-9]{64}$/);
await assert.rejects(validateBlock([first,first]));
await assert.rejects(validateBlock([{...first,data:{...receipt,hash:'b'.repeat(64)}},second]));
const bad=await signed(a,{...receipt,hash:'a'.repeat(64)});
assert.equal(await offender([first,bad]),a.id);
await assert.rejects(offender([first,first]));
const notice=await signed(a,{type:'report',id:inv.id,node:a.id,other:b.id,hash:await digest(second.data)});
assert.equal((await validateReport({notice,link:second,block})).other,b.id);
await assert.rejects(validateReport({notice,link:first,block}));
console.log('OK duas assinaturas, denúncia autenticada, falsificação rejeitada e prova de conflito');

const secret=utils.randomSecretKey(),from=addressOf(secret),to=addressOf(utils.randomSecretKey());
const tag=await digest('pedido');
let funds='0x3b9aca00',chain='0xa4ec',status='0x0';
globalThis.fetch=async(url,options)=>{
  assert.ok(['forno.celo.org','celo.drpc.org','celo-rpc.publicnode.com'].includes(new URL(url).host));
  const {method,id,params}=JSON.parse(options.body);
  const position={from,to:token,blockHash:'0x'+'a'.repeat(64),blockNumber:'0x50',transactionIndex:'0x0'};
  const result={eth_chainId:chain,eth_getTransactionCount:'0x1',eth_call:funds,eth_gasPrice:'0x2540be400',
    eth_maxPriorityFeePerGas:'0x1',eth_estimateGas:'0x30d40',eth_blockNumber:'0x100',
    eth_getBlockByNumber:{number:params[0]==='finalized'?'0x60':'0x50',hash:position.blockHash},
    eth_getTransactionReceipt:{...position,status,logs:[],transactionHash:method==='eth_getTransactionReceipt'?hashes[0]:null},
    eth_getTransactionByHash:method==='eth_getTransactionByHash' ? {
      ...position,nonce:'0x1',value:'0x0',type:'0x7b',chainId:'0xa4ec',hash:hashes[0],feeCurrency:'0x2f25deb3848c207fc8e0c34035b3ba7fc157602b',
      input:'0x'+txs[0].raw.slice(txs[0].raw.indexOf('a9059cbb'),txs[0].raw.indexOf('a9059cbb')+200)
    }:{}}[method];
  assert.notEqual(result,undefined);
  return Response.json({id,result});
};
const deal={from,to,gross:2000000,kind:'zypay'};
const q=await quote(deal,tag);
assert.equal(q.required,deal.gross);
assert.equal(q.net+q.cost+q.commission,deal.gross);
const sell=await quote({...deal,kind:'receivePix'},tag);
assert.equal(sell.net,deal.gross);
assert.equal(sell.required,deal.gross+sell.cost+sell.commission);
const txs=[await signStep(q,secret,0),await signStep(q,secret,1)];
for (const [i,tx] of txs.entries()) {
  const raw=Buffer.from(tx.raw.slice(2),'hex');
  assert.equal(raw[0],0x7b);
  assert.equal(raw[1],0xf8);
  assert.equal(raw[2],raw.length-3);
  let at=3, unsigned;
  const fields=[];
  while (at<raw.length) {
    if (fields.length===10) unsigned=Buffer.concat([Buffer.from([0x7b,0xf8,at-3]),raw.subarray(3,at)]);
    const p=raw[at++];
    if (p<128) fields.push(Buffer.from([p]));
    else if (p===192) fields.push([]);
    else {
      const length=p===184?raw[at++]:p-128;
      fields.push(raw.subarray(at,at+length));
      at+=length;
    }
  }
  assert.equal(fields.length,13);
  assert.equal(fields[0].toString('hex'),'a4ec');
  assert.equal(fields[1][0],i+1);
  assert.equal('0x'+fields[5].toString('hex'),token);
  assert.equal(fields[6].length,0);
  assert.equal(fields[7].subarray(0,4).toString('hex'),'a9059cbb');
  assert.equal('0x'+fields[7].subarray(16,36).toString('hex'),(i?commissionAddress:to).toLowerCase());
  assert.equal(fields[7].subarray(68).toString('hex'),tag);
  assert.deepEqual(fields[8],[]);
  assert.equal(fields[9].toString('hex'),'2f25deb3848c207fc8e0c34035b3ba7fc157602b');
  const padded=buf=>buf.toString('hex').padStart(64,'0');
  const sig=Buffer.from([fields[10][0]||0,...Buffer.from(padded(fields[11])+padded(fields[12]),'hex')]);
  assert.deepEqual(await recoverPublicKeyAsync(sig,keccak_256(unsigned),{prehash:false}),getPublicKey(secret));
}
const hashes=txs.map(t=>t.hash);
await assert.rejects(confirmed(deal,tag,q.net,hashes),/revertida/);
status='0x1';
await assert.rejects(confirmed(deal,tag,q.net,hashes),/não corresponde/);
funds='0x1';
await assert.rejects(quote(deal,tag),/Saldo/);
chain='0x1';
await assert.rejects(quote(deal,tag),/fora da rede/);
secret.fill(0);
console.log('OK CIP-64 decodificado, recuperação das duas assinaturas, rede errada, saldo, reversão e recibo incorreto');
