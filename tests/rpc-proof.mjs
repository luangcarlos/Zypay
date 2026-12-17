import assert from 'node:assert/strict';
import {mainnet,endpoints,retryDelays} from '../payments/rpc.js';
retryDelays.splice(0,retryDelays.length,1,1);
const hash='0x'+'e'.repeat(64);
const position={transactionIndex:'0x0',blockNumber:'0x10',blockHash:'0x'+'b'.repeat(64)};
const tx={...position,hash,nonce:'0x4',chainId:'0xa4ec',type:'0x7b',value:'0x0',from:'0x'+'a'.repeat(40),to:'0x'+'c'.repeat(40)};
const receipt={...position,transactionHash:hash,status:'0x1',from:tx.from,to:tx.to,
  logs:[{...position,transactionHash:hash,topics:[],address:tx.to,data:'0x'}]};
let alter=()=>{};
globalThis.fetch=async(url,{body})=>{
  const {id,method}=JSON.parse(body);
  const pair=structuredClone({tx,receipt});
  alter(pair,endpoints.indexOf(url));
  const result=method==='eth_chainId'?'0xa4ec':method==='eth_getTransactionReceipt'?pair.receipt:pair.tx;
  return Response.json({id,result});
};
const rpc=await mainnet();
assert.deepEqual((await rpc.proof(hash)).r,receipt);
alter=(p,i)=>{if(i===0)p.tx.nonce='0x5';if(i===2)p.receipt.status='0x0';};
await assert.rejects(rpc.proof(hash),/concordância/);
for(const modify of [
  p=>p.tx.blockNumber='0x11',p=>p.tx.chainId='0x1',p=>p.tx.value='0x1',
  p=>p.receipt.logs[0].removed=true,p=>p.receipt.logs[0].transactionHash='0x'+'f'.repeat(64),
  p=>p.receipt.transactionIndex='0x1',p=>p.tx.type='0x2'
]) {
  alter=(p,i)=>{if(i===0)modify(p);};
  assert.deepEqual((await rpc.proof(hash)).r,receipt);
  alter=modify;
  await assert.rejects(rpc.proof(hash),/concordância/);
}
alter=p=>{p.receipt=null;};
assert.equal((await rpc.proof(hash)).r,undefined);
console.log('OK quórum da prova completa, posição, moeda, rede, log removido e tolerância a um provedor divergente');
