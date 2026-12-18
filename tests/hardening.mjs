import assert from 'node:assert/strict';
import { follows } from '../payments/release.js';
import { checkLimit,elevated,history,pixLimit,tiers } from '../payments/risk.js';
import { correlations,selectWitnesses } from '../payments/witnesses.js';
import { commissionAddress,digest } from '../payments/rules.js';
import { verifyPlan,confirmed } from '../payments/celo.js';
import { mainnet,endpoints } from '../payments/rpc.js';
import { readBytes,readJSON } from '../payments/response.js';

const text=JSON.stringify({nome:'João'}),utf8=new TextEncoder().encode(text);
function response() {
  return new Response(new ReadableStream({start(stream) {
    for (const byte of utf8) stream.enqueue(Uint8Array.of(byte));
    stream.close();
  }}),{headers:{'Content-Length':'1'}});
}
assert.deepEqual(await readBytes(response(),utf8.length),utf8);
assert.deepEqual(await readJSON(response(),utf8.length),JSON.parse(text));
await assert.rejects(readBytes(response(),text.length));
await assert.rejects(readJSON(response(),text.length));
await assert.rejects(readJSON(new Response(Uint8Array.of(34,255,34))));
console.log('OK limite por bytes reais, UTF-8 fragmentado e codificação inválida');

const node='a'.repeat(64),other='b'.repeat(64),third='c'.repeat(64);
const anchor={id:other,sequence:1};
assert.ok(follows(anchor,other,[node]));
assert.ok(follows(anchor,third,[node,other]));
assert.ok(!follows(anchor,node,[]));
assert.ok(!follows(anchor,third,[node]));
assert.ok(!follows(anchor,third,[node,third]));
const votes=[{votes:[node,other].map(node=>({data:{node,release:third,commission:commissionAddress}}))}];
const orders=Array.from({length:5},()=>({ballots:votes}));
assert.ok(correlations(orders)(node,other));
assert.ok(!correlations(orders)(node,third));
const engine={state:{orders},blocked:new Set(['invalid']),stats:new Map()};
assert.deepEqual(selectWitnesses([node,other,third,'invalid',node],engine,()=>.12),[node,third,other]);
console.log('OK continuidade da versão, recusa de retrocesso, grupos recorrentes e seleção sem duplicatas');

const state={audits:[]};
const old=Date.now()-32*86400000;
for (let i=0;i<=500;i++) {
  const expected=tiers.findLast(r=>i>=r[0])[1];
  assert.equal(pixLimit(state,node),expected);
  assert.equal(pixLimit(state,node,{},1),5000);
  assert.throws(()=>checkLimit(state,node,{},expected+1));
  checkLimit(state,node,{},expected);
  // Cada contraparte conta uma vez por semana: 50 contrapartes ao longo de 10 semanas.
  state.audits.push({nodes:[node,'peer'+(i%50)],volume:10000000,hash:String(i),checked:old-Math.floor(i/50)*7*86400000});
}
assert.equal(pixLimit(state,node,{disputed:1}),500000);
assert.equal(pixLimit(state,node,{},2),25000);
assert.equal(pixLimit(state,node,{},3),100000);
assert.equal(pixLimit(state,node,{},4),500000);
assert.equal(pixLimit({audits:state.audits.map(a=>({...a,volume:1}))},node),5000);
assert.equal(pixLimit({audits:state.audits.map(a=>({...a,checked:Date.now()}))},node),5000);
assert.equal(pixLimit({audits:state.audits.map(a=>({...a,nodes:[node,other]}))},node),5000);
assert.equal(history({audits:[...state.audits,...state.audits]},node).count,501);
// Autonegociação: 500 negociações com 50 identidades na mesma semana valem 50, não 500.
const burst={audits:state.audits.map(a=>({...a,checked:old}))};
assert.equal(history(burst,node).count,50);
assert.equal(pixLimit(burst,node),100000,'nível 3 em vez do 5');
// Contrapartes com prova de trabalho provisória não contam.
assert.equal(history(state,node,Date.now(),id=>id!=='peer0').count,11);
console.log('OK reputação: uma vez por semana por contraparte e sem identidades provisórias');
assert.ok(elevated({kind:'zypay',gross:10000000}));
assert.ok(!elevated({kind:'payPix',cents:5000}));
console.log('OK cinco níveis de risco, idade, volume, diversidade, denúncias, votos e valores elevados');

const d={from:'0x'+'1'.repeat(40),to:'0x'+'2'.repeat(40),kind:'zypay',gross:2000000,minimum:1986000};
const tag=await digest(d);
const plan={from:d.from,to:d.to,net:d.minimum,tag,feeTag:tag,nonce:'0',cost:4000,price:'10000000000',tip:'1',
  required:d.gross,available:d.gross,commission:10000,limits:['200000','200000'],probeTag:null};
await verifyPlan(d,plan);
for (const change of [{to:commissionAddress},{from:commissionAddress},{net:999999},{commission:9000},
    {tag:third},{feeTag:node},{price:'1'},{limits:['200000']},{required:1}])
  await assert.rejects(verifyPlan(d,{...plan,...change}));
await assert.rejects(confirmed(d,tag,plan.net,['0x'+node]));
let heads=['0x80','0x70','0x30'],canonical=[node,node,other];
globalThis.fetch=async(url,opts)=>{
  const i=endpoints.indexOf(url);
  const {id,method,params}=JSON.parse(opts.body);
  return Response.json({id,result:method==='eth_chainId'?'0xa4ec':params[0]==='finalized'?
    {number:heads[i],hash:'0x'+third}:{number:params[0],hash:'0x'+canonical[i]}});
};
const rpc=await mainnet(),receipts=[{blockNumber:'0x60',blockHash:'0x'+node}];
assert.equal(await rpc.finalized(receipts),true);
heads[1]='0x58';
assert.equal(await rpc.finalized(receipts),false);
heads[1]='0x90';
canonical[1]=other;
assert.equal(await rpc.finalized(receipts),false);
heads[2]='0x90';
await assert.rejects(rpc.finalized(receipts));
console.log('OK validação do plano, rejeição de sequência incompleta e finalização verificada por dois RPCs');
