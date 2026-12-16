import assert from 'node:assert/strict';
import { newIdentity } from '../p2p/protocol.js';
import { digest } from '../payments/rules.js';
import { signed, validateBlock, validateReport, offender } from '../payments/journal.js';
import { migrateReports, reputation } from '../payments/reputation.js';

const [target,a,b,c]=await Promise.all(Array.from({length:4},()=>newIdentity()));
const peer=target.id;
const fresh=()=>({orders:[],blocks:[],reports:[],proofs:[]});
const stats=state=>reputation(state).stats.get(peer);
const blocked=state=>reputation(state).blocked.has(peer);

async function trade(counterparty,previous) {
  const id=crypto.randomUUID();
  const base={id,type:'receipt',prev:previous,hash:await digest(['teste',id])};
  const link=await signed(target,{...base,node:peer,other:counterparty.id});
  const other=await signed(counterparty,{...base,node:counterparty.id,other:peer});
  const block=[link,other];
  const hash=await validateBlock(block);
  const notice=await signed(counterparty,{type:'report',id,node:counterparty.id,other:peer,hash:await digest(link.data)});
  const report={notice,link,block};
  await validateReport(report);
  return {entry:{block,hash},report};
}
const history=[];
for (let i=0;i<100;i++)
  history.push(await trade([a,b,c][i%3],history.at(-1)?.entry.hash || '0'.repeat(64)));
function network(count,indices) {
  return {...fresh(),blocks:history.slice(0,count).map(t=>t.entry),reports:indices.map(i=>history[i].report)};
}

assert.equal(blocked(network(100,[0,1])),false);
assert.equal(blocked(network(100,[0,1,2])),false);
assert.equal(blocked(network(9,[0,1,2])),false);
assert.equal(blocked(network(10,[0,1,2])),true);
assert.equal(blocked(network(10,[0,1,3,4])),false);
assert.equal(blocked(network(30,[0,1,2])),true);
assert.equal(blocked(network(31,[0,1,2])),false);
assert.equal(blocked(network(100,[0,1,2,3,4,5,6,7,8,9])),true);

const deduplicated=network(30,[0,1,2,2,2]);
deduplicated.blocks.push(history[0].entry,{block:history[1].entry.block.toReversed()});
deduplicated.orders.push({id:history[0].report.notice.data.id,peer,done:100,block:history[0].entry.block});
assert.equal(stats(deduplicated).total,30);
assert.equal(stats(deduplicated).disputed,3);
assert.equal(stats(deduplicated).reporters,3);
assert.equal(stats(deduplicated).failures,0);
deduplicated.blocks.push(history[30].entry);
assert.equal(blocked(deduplicated),false);
const beforeBlock=network(9,[1,2,9]);
assert.equal(stats(beforeBlock).total,10);
assert.equal(blocked(beforeBlock),true);
console.log('OK taxa de 10%, amostra de 10, 3 denunciantes, deduplicação e recuperação de reputação');

const warning=network(10,[0,1]);
const id=crypto.randomUUID();
const link=await signed(target,{type:'link',id,node:peer,other:c.id,hash:await digest(id)});
const notice=await signed(c,{type:'report',id,node:c.id,other:peer,hash:await digest(link.data)});
await validateReport({link,notice});
warning.reports.push({link,notice});
assert.equal(stats(warning).alerts,1);
assert.equal(stats(warning).reporters,2);
assert.equal(stats(warning).total,10);
assert.equal(blocked(warning),false);
const first=history[0].report.link;
const pair=[first,await signed(target,{...first.data,hash:await digest('outra confirmação')})];
assert.equal(await offender(pair),peer);
warning.proofs.push(pair);
assert.equal(blocked(warning),true);
console.log('OK alerta sem recibo não entra na taxa e prova de conflito independe da taxa');

const local=fresh();
const record=(at,fields)=>local.orders.unshift({id:crypto.randomUUID(),peer,created:at,...fields});
record(1,{failed:'principal',failedAt:1});
record(2,{error:'Consulta pendente'});
record(3,{failed:'commission',failedAt:3,reportedAt:4});
assert.equal(stats(local).failures,2);
assert.equal(blocked(local),false);
record(5,{done:5,peer:c.id});
assert.equal(stats(local).failures,2);
record(6,{done:6});
assert.equal(stats(local).failures,0);
record(7,{reportedAt:7});
record(8,{done:8,reportedAt:9});
assert.equal(blocked(local),false);
record(10,{reportedAt:10});
assert.equal(stats(local).failures,3);
assert.equal(blocked(local),true);
assert.ok(!reputation(local).blocked.has(c.id));
local.orders[0].done=11;
assert.equal(stats(local).failures,0);
assert.equal(blocked(local),false);

const legacy=network(1,[0]);
legacy.blocked=[peer];
legacy.orders.push({id:first.data.id,peer,done:1,block:history[0].entry.block});
migrateReports(legacy,a.id);
assert.equal(stats(legacy).failures,1);
assert.equal(blocked(legacy),false);
assert.ok(!Object.hasOwn(legacy,'blocked'));
console.log('OK falhas por nó e por ordem, sucesso zera, migração do bloqueio antigo');
