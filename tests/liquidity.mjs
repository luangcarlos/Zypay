// Teste lógico do pagamento com teste de liquidez, sem rede e sem navegador.
// O fluxo completo com dois perfis está em `node tests/payments.mjs --liquidity`.
import assert from 'node:assert/strict';
import { utils } from '../auth/vendor/secp256k1/index.js';
import { addressOf } from '../auth/wallet.js';
import { quote, verifyPlan, reserve, signStep } from '../payments/celo.js';
import { owed, pendingCost, liquid } from '../payments/liquidity.js';
import { digest, fee, commissionAddress } from '../payments/rules.js';

const secret=utils.randomSecretKey(),from=addressOf(secret),to=addressOf(utils.randomSecretKey());
let funds=1000000000;
globalThis.fetch=async(url,options)=>{
  const {method,id}=JSON.parse(options.body);
  const result={eth_chainId:'0xa4ec',eth_getTransactionCount:'0x1',eth_call:'0x'+funds.toString(16),eth_gasPrice:'0x2540be400',
    eth_maxPriorityFeePerGas:'0x1',eth_estimateGas:'0x30d40',eth_blockNumber:'0x100'}[method];
  assert.notEqual(result,undefined,method);
  return Response.json({id,result});
};

// Transferência direta: o acordo novo sempre pede o teste de 0,000001 USDC.
const d={type:'agreement',node:'a'.repeat(64),client:'b'.repeat(64),id:crypto.randomUUID(),kind:'zypay',
  from,to,gross:2000000,cents:1000,price:5000000,probe:1,audit:1};
d.minimum=(await quote(d,await digest(d))).net;
const tag=await digest(d);
const q=await quote(d,tag);
assert.equal(q.limits.length,3);
assert.ok(q.probeTag);
assert.equal(q.required,d.gross);
assert.equal(q.net+q.cost+q.commission,d.gross);
await verifyPlan(d,q);
// Um plano sem o teste não é aceito para um acordo que o exige.
await assert.rejects(verifyPlan(d,{...q,probeTag:null,limits:q.limits.slice(1)}));
// Acordos anteriores, sem o campo, continuam em dois envios.
const legacy={...d};delete legacy.probe;
assert.equal((await quote(legacy,await digest(legacy))).limits.length,2);
const steps=[0,1,2].map(i=>signStep(q,secret,i));
const amounts=(await Promise.all(steps)).map(t=>parseInt(t.raw.slice(t.raw.indexOf('a9059cbb')+72,t.raw.indexOf('a9059cbb')+136),16));
assert.deepEqual(amounts,[1,q.net-1,q.commission]);
console.log('OK transferência direta em três envios: teste mínimo, restante e comissão');

// Saldo que o remetente precisa ter antes de cada etapa.
const gas=q.limits.map(g=>reserve(BigInt(g),BigInt(q.price)));
assert.equal(pendingCost(q,0),q.required);
assert.equal(pendingCost(q,1),q.net-1+q.commission+gas[1]+gas[2]);
assert.equal(pendingCost(q,2),q.commission+gas[2]);
assert.throws(()=>pendingCost(q,3));
// O mínimo conferido pela outra ponta não depende do gás e nunca excede o do remetente.
assert.equal(owed(d,q.net),q.net+fee(d.gross));
assert.equal(owed(d,q.net,true),q.net-1+fee(d.gross));
assert.ok(owed(d,q.net)<=pendingCost(q,0));
assert.ok(owed(d,q.net,true)<=pendingCost(q,1));
assert.throws(()=>owed(d,d.gross+1));

// Remetente honesto: com exatamente o débito máximo, depois do teste e do pior gás, continua apto.
let wallet=q.required;
assert.ok((await liquid(from,pendingCost(q,0),async()=>wallet)).ok);
wallet-=1+gas[0];
assert.ok((await liquid(from,pendingCost(q,1),async()=>wallet)).ok);
assert.ok((await liquid(from,owed(d,q.net,true),async()=>wallet)).ok);
// Saque de 1 unidade após o teste: o remetente para e o recebedor recusa o restante.
wallet-=gas[1]+gas[2]+1;
assert.ok(!(await liquid(from,pendingCost(q,1),async()=>wallet)).ok);
wallet=owed(d,q.net,true)-1;
assert.ok(!(await liquid(from,owed(d,q.net,true),async()=>wallet)).ok);
await assert.rejects(liquid('0x0',1,async()=>1));
await assert.rejects(liquid(from,0,async()=>1));
console.log('OK nova consulta de saldo antes do restante, gás incluído para o remetente e detecção de saque após o teste');

// Recebimento PIX mediado: o mediador envia o bruto e paga comissão e gás à parte.
const sell={...d,kind:'receivePix',id:crypto.randomUUID()};
sell.minimum=sell.gross;
const st=await digest(sell);
const s=await quote(sell,st);
assert.equal(s.net,sell.gross);
assert.equal(s.limits.length,3);
assert.equal(s.required,sell.gross+s.commission+s.cost);
await verifyPlan(sell,s);
// Antes do PIX de teste e antes de liberar o restante: bruto e comissão disponíveis.
assert.equal(owed(sell,sell.gross),sell.gross+fee(sell.gross));
let mediator=s.required;
mediator-=1+reserve(BigInt(s.limits[0]),BigInt(s.price));
assert.ok(mediator>=pendingCost(s,1) && mediator>=owed(sell,sell.gross,true));
funds=sell.gross;
await assert.rejects(quote(sell,st),/Saldo/);
// Pagamento PIX mediado: o cliente envia o líquido ao mediador, que paga o PIX pela instituição.
funds=1000000000;
const buy={...d,kind:'payPix',id:crypto.randomUUID()};
const b=await quote(buy,await digest(buy));
assert.equal(b.limits.length,3);
assert.equal(b.required,buy.gross);
assert.notEqual(b.to,commissionAddress);
secret.fill(0);
console.log('OK PIX mediado: liquidez do mediador e do pagador conferida antes do teste e antes do restante');
