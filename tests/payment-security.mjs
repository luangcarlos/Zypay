import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { commissionAddress, digest } from '../payments/rules.js';
import { majority } from '../payments/majority.js';
import { verifyRelease } from '../payments/release.js';
import { mainnet, endpoints } from '../payments/rpc.js';
import { signed, validateReport,offender } from '../payments/journal.js';
import { newIdentity } from '../p2p/protocol.js';

const release='a'.repeat(64);
const payer={commission:commissionAddress,release};
const against={...payer,commission:'0x'+'1'.repeat(40)};
const vote=(i,good=true,role='node')=>({who:String(i),role,...(good?payer:against)});
const boot=(i,good)=>vote(i,good,'bootstrap');
const decide=(...votes)=>majority(votes,payer);
assert.throws(()=>decide(),/externo/);
assert.throws(()=>decide(boot(1,false)),/carteira/);
assert.throws(()=>majority([boot(1,true)],against),/carteira/);
assert.equal(decide(boot(1,true),boot(1,true)).external,1);
assert.equal(decide(vote(1),vote(1),boot(1,false)).decision,'nós');
assert.throws(()=>decide(vote(1,false),boot(1,true)),/carteira/);
assert.equal(decide(vote(1),vote(2,false),boot(1,false),boot(2,true)).decision,'pagador');
assert.throws(()=>decide(vote(1),vote(1,false)),/incompat/);
assert.throws(()=>decide({...vote(1),release:'0'.repeat(64)}),/versão/);
assert.throws(()=>decide(vote(1),vote(2,false),boot(1,false)),/carteira/);
assert.equal(decide(...[1,2,3,4,5,6].map(i=>vote(i,i<6)),boot(1,false),boot(2,false)).agree,5);
console.log('OK maioria, desempate, endereços divergentes, repetição e mínimo de uma testemunha');

const load=file=>readFile(new URL('../'+file,import.meta.url));
const raw=await load('p2p/release.json');
const hash=data=>createHash('sha256').update(data).digest('hex');
assert.equal(await verifyRelease(raw,load),hash(raw));
const manifest=JSON.parse(raw);
for (const [name,expected] of Object.entries(manifest.files)) assert.equal(hash(await load(name)),expected,name);
await assert.rejects(verifyRelease(raw,p=>p==='payments/rules.js'?Buffer.from('x'):load(p)),/arquivos/);
manifest.files['app.js']='b'.repeat(64);
await assert.rejects(verifyRelease(Buffer.from(JSON.stringify(manifest)),load),/arquivos/);
console.log('OK manifesto assinado, hashes de JS, PHP e HTML e recusa de alterações');

const [a,b]=await Promise.all([newIdentity(),newIdentity()]);
const id=crypto.randomUUID();
const declaration={type:'commission',rule:'Zypay2/Celo/fee-1',id,node:a.id,other:b.id,wallet:commissionAddress};
const validDeclaration=await signed(a,declaration);
await assert.rejects(offender([validDeclaration]));
const modified={...declaration,wallet:against.commission};
await assert.rejects(offender([{...validDeclaration,data:modified}]));
assert.equal(await offender([await signed(a,modified)]),a.id);
console.log('OK prova assinada de desvio de comissão e rejeição de denúncia forjada');
const details={gross:120000,cents:60,description:'Divergência de valor',wallet:commissionAddress,at:Date.now()};
const link=await signed(b,{type:'link',node:b.id,other:a.id,id,hash:release,
  terms:await digest([id,a.id,commissionAddress.toLowerCase(),details.gross,details.cents])});
const claim=async data=>validateReport({link,notice:await signed(a,{type:'report',node:a.id,other:b.id,id,
  hash:await digest(link.data),details:data})});
assert.equal((await claim(details)).details.wallet,commissionAddress);
await assert.rejects(claim({...details,wallet:against.commission}));
await assert.rejects(claim({...details,gross:999999}));
await assert.rejects(claim({...details,description:'x'.repeat(401)}));
console.log('OK denúncia com compromisso de carteira e valor, recusa de substituição pelo reclamante');

const sent=[];
let values=['0x1','0x1','0x2'], networks=['0xa4ec','0xa4ec','0xa4ec'];
globalThis.fetch=async(url,options)=>{
  const {id,params,method}=JSON.parse(options.body);
  const i=endpoints.indexOf(url);
  if (method==='eth_sendRawTransaction') {
    sent.push([i,params[0]]);
    if (!i) throw Error('resposta perdida');
    return Response.json({id,result:'hash'});
  }
  const value=(method==='eth_chainId'?networks:values)[i];
  if (value===undefined) throw Error('offline');
  return Response.json({result:value,id});
};
const rpc=await mainnet();
assert.equal(await rpc('eth_call'),'0x1');
values=['0x9','0x1','0x5'];
await assert.rejects(rpc('eth_call'),/concord/);
assert.equal(await rpc('eth_blockNumber'),'0x5');
values=['0x5','0x6'];
assert.equal(await rpc('eth_blockNumber'),'0x5');
assert.equal(await rpc('eth_estimateGas'),'0x6');
values=[null,{},null];
assert.equal(await rpc('eth_getTransactionByHash'),null);
values=[{blockHash:'a',status:'0x1'},{blockHash:'a',status:'0x0'},null];
await assert.rejects(rpc('eth_getTransactionReceipt'),/concord/);
values=['0x5'];
await assert.rejects(rpc('eth_blockNumber'),/concord/);
const tx={hash:'hash',raw:'mesmos bytes'};
await assert.rejects(rpc.broadcast(tx));
assert.equal(sent.length,1);
await rpc.broadcast(tx);
assert.deepEqual(sent,[[0,tx.raw],[1,tx.raw]]);
networks=['0xa4ec','0x1','0xa4ec'];
values=['0x1','0x1','0x2'];
await assert.rejects((await mainnet())('eth_call'),/concord/);
networks=['0xa4ec','0x1','0x1'];
await assert.rejects(mainnet(),/fora da rede/);
console.log('OK RPC divergente ou indisponível, rede errada e retransmissão dos mesmos bytes');
