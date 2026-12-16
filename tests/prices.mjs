import assert from 'node:assert/strict';
import {currentPrice,marketPrice,exchange,centsFor,invoiceBRL} from '../payments/prices.js';
import {parseInvoice,invoiceCode} from '../payments/rules.js';
import {elevated} from '../payments/risk.js';
const time=Date.now();
let offers=[];
const engine={me:'self',state:{offers:[]},blocked:new Set(['blocked']),mesh:{offers:()=>offers},
  invoice:(gross,rate)=>({id:crypto.randomUUID(),node:'e'.repeat(64),to:'0x'+'e'.repeat(40),expires:time+900000,gross,...rate})};
const offer=(node,price,side='Compra')=>({node,price,qty:1e7,side,expires:time+10000,at:time});
let calls=0;
globalThis.fetch=async url=>{
  calls++;
  return url.includes('coinbase')?Response.json({data:{currency:'USDC',rates:{BRL:'5.10'}}}):
    Response.json([{pair:'USDC-BRL',last:'5.30'}]);
};
offers=[offer('one',4700000),offer('one',4900000,'Venda'),offer('two',5100000),offer('three',50000000),
  offer('blocked',10000),{...offer('expired',1),expires:time},{...offer('closed',5000),closed:true}];
assert.equal((await exchange(engine)).price,5100000);
assert.equal(calls,0);
offers=[];
assert.equal(marketPrice(engine),null);
assert.equal((await exchange(engine)).price,5200000);
assert.equal(calls,2);
offers=[offer('one',4999950)];
assert.equal(currentPrice(engine).price,4999950);
for (const cents of [1,19,5000,5001,1234567]){
  const o=await invoiceBRL(engine,cents);
  const code=invoiceCode(o),d=parseInvoice(code);
  assert.equal(d.cents,cents);
  assert.equal(centsFor(d.gross,d.price),cents);
  assert.equal(elevated({...d,kind:'zypay'}),cents>5000);
  await assert.rejects(async()=>parseInvoice(code.replace('.'+d.gross+'.','.'+(d.gross+10)+'.')));
}
offers=[];
Date.now=()=>time+65000;
globalThis.fetch=async url=>url.includes('coinbase')?Response.json({data:{currency:'USDC',rates:{BRL:'5.10'}}}):
  Response.json([{pair:'USDC-BRL',last:'6.30'}]);
await assert.rejects(exchange(engine),/divergente/);
globalThis.fetch=async url=>url.includes('coinbase')?new Response('',{status:503}):
  Response.json([{pair:'USDC-BRL',last:'5.31'}]);
assert.equal((await exchange(engine)).price,5310000);
console.log('OK mediana por nó, filtros de ofertas, duas fontes, divergência, retorno ao Mercado, conversão exata e limiar de R$ 50');
