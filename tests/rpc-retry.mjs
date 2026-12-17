// Provedores públicos limitam rajadas: uma recusa isolada não pode derrubar a transferência,
// e a rede de cada provedor não é conferida de novo a cada etapa.
import assert from 'node:assert/strict';
import { mainnet, endpoints, retryDelays, forgetChain } from '../payments/rpc.js';
import { majority } from '../payments/majority.js';
retryDelays.splice(0,retryDelays.length,5,5);
const calls={};
let limited=0, broken=new Set();
globalThis.fetch=async(url,{body})=>{
  const {id,method}=JSON.parse(body);
  calls[method]=(calls[method]||0)+1;
  // Um provedor fora e outro com limite de taxa nas primeiras respostas.
  if (broken.has(url)) throw TypeError('Failed to fetch');
  if (url===endpoints[1] && limited>0) { limited--; return new Response('rate limited',{status:429}); }
  const result=method==='eth_chainId'?'0xa4ec':method==='eth_call'?'0x'+(1000).toString(16):'0x10';
  return Response.json({id,result});
};
broken.add(endpoints[2]); limited=2;
let rpc=await mainnet();
assert.equal(await rpc('eth_call',{to:'0x'+'1'.repeat(40),data:'0x'},'latest'),'0x3e8');
// Sem nova conferência da rede na etapa seguinte.
const chains=calls.eth_chainId;
rpc=await mainnet();
await rpc('eth_getTransactionCount','0x'+'2'.repeat(40),'pending');
assert.equal(calls.eth_chainId,chains);
// Dois provedores fora: falha com a mensagem conhecida e a rede é conferida de novo depois.
broken.add(endpoints[1]);
await assert.rejects(rpc('eth_call',{},'latest'),/concordância/);
broken.clear(); limited=0;
rpc=await mainnet();
assert.ok(calls.eth_chainId>chains);
assert.equal(await rpc('eth_call',{},'latest'),'0x3e8');
forgetChain();

// Versões vizinhas do histórico assinado votam a favor; outra versão qualquer não.
const release='a'.repeat(64), previous='b'.repeat(64), stranger='c'.repeat(64);
const commission='0x2994468a60f4843986bc0c7C604d2478aD7bDB46';
const payer={commission,release};
const vote=(who,r,role='node')=>({who,role,commission,release:r});
assert.equal(majority([vote(1,release,'bootstrap'),vote(2,previous)],payer,r=>r===previous).agree,2);
// Versão desconhecida com a carteira oficial se abstém; sozinha não autoriza nada.
assert.equal(majority([vote(1,release,'bootstrap'),vote(2,stranger),vote(3,stranger)],payer).agree,1);
assert.throws(()=>majority([vote(2,stranger)],payer),/versão/);
// Carteira errada continua votando contra.
assert.throws(()=>majority([vote(1,release,'bootstrap'),{...vote(2,release),commission:'0x'+'9'.repeat(40)},{...vote(3,stranger),commission:'0x'+'9'.repeat(40)}],payer),/comissão/);
console.log('OK repetição dos RPCs, rede conferida por 5 min e versões vizinhas na votação');

// Saldo em 'latest' com um provedor um bloco atrás: repetir no bloco comum.
{
  const heights=['0x20','0x21','0x20'];
  globalThis.fetch=async(url,{body})=>{
    const {id,method,params}=JSON.parse(body);
    const i=endpoints.indexOf(url);
    if (method==='eth_chainId') return Response.json({id,result:'0xa4ec'});
    if (method==='eth_blockNumber') return Response.json({id,result:heights[i]});
    if (method==='eth_call') {
      const tag=params.at(-1);
      const value=tag==='latest'?['0x1','0x2','0x3'][i]:'0x5';
      return Response.json({id,result:value});
    }
    return Response.json({id,result:'0x0'});
  };
  forgetChain();
  const rpc=await mainnet();
  assert.equal(await rpc('eth_call',{to:'0x'+'1'.repeat(40),data:'0x'},'latest'),'0x5');
  console.log('OK saldo conferido no bloco comum quando um provedor está atrás');
}
