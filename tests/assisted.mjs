import assert from 'node:assert/strict';
import { browser,php,until,delay } from './chrome.mjs';
import {newIdentity,sessionPair,signSession,sessionKeys,sealSession,openSession} from '../p2p/protocol.js';
import { Sessions } from '../p2p/sessions.js';

// Relógio controlado. Uma sessão nunca pode ser confirmada só pelo PHP, por
// repetição de um pulso antigo, nem depois de uma troca de bootstrap.
const [me,other]=await Promise.all([newIdentity(),newIdentity()]);
const node = {
  identity:me,
  id:'local',links:new Map(),cards:new Map(),verified:new Set(),quality:{blocked:()=>false},
  bootstrap:{session:'A',state:'online',url:'local',complete:true,enabled:true},
  activeIds:()=>[...node.cards.keys()],plan:()=>({preferred:node.activeIds()}),
  log(){}, changed(){}
};
for (let i=0;i<8;i++) node.cards.set('peer'+i,{via:'local'});
node.cards.set('peer0',{...other,via:'local'});
const sessions=new Sessions(node);
sessions.post=async()=>true;
const now=Date.now();
sessions.tick(now-7000);
sessions.tick(now);
assert.equal(sessions.rows.size,5);
const id='peer0', row=sessions.rows.get(id);
assert.ok(row.challenge && !sessions.ready(id));
const remote=await sessionPair(),pair=await row.pair;
const hello={kind:'hello',id:row.challenge,sid:row.local,key:pair.key};
const answer={kind:'hello-ack',id:row.challenge,for:row.local,sid:crypto.randomUUID(),key:remote.key};
answer.proof=await signSession(other,me,hello,answer);
await assert.rejects(sessions.receive(id,{...answer,proof:'A'.repeat(88)}));
const fromOther={kind:'hello',id:crypto.randomUUID(),sid:answer.sid,key:remote.key};
await sessions.receive(id,fromOther);
await sessions.receive(id,{...answer,id:crypto.randomUUID()});
await sessions.receive(id,{...answer,for:crypto.randomUUID()});
await sessions.receive('peer1',answer);
assert.ok(!sessions.ready(id) && !sessions.ready('peer1'));
await sessions.receive(id,answer);
assert.ok(sessions.ready(id));
const back={kind:'hello-ack',id:fromOther.id,for:answer.sid,sid:row.local,key:pair.key};
back.proof=await signSession(me,other,fromOther,back);
const keys=await sessionKeys(other,me,remote,fromOther,back);
const packet=await sealSession(keys.send,other.id,me.id,{x:1});
assert.deepEqual(await openSession(row.keys.receive,packet),{x:1});
await assert.rejects(openSession(row.keys.receive,{...packet,at:packet.at+1}));
await assert.rejects(openSession(row.keys.receive,{...packet,to:other.id}));
const expires=row.until;
await sessions.receive(id,answer);
assert.equal(row.until,expires);
assert.equal(sessions.ready(id,expires),false);
node.bootstrap.session='B';
assert.equal(sessions.ready(id),false);
sessions.tick();
await sessions.receive(id,answer);
assert.equal(sessions.ready(id),false);
console.log('OK limite, destinatário, desafio, expiração e rejeição de confirmação antiga');

// Dois perfis e PHP reais. Deixa as ofertas e respostas SDP passarem, mas
// simula a falta de rota ICE nos dois sentidos. Sem ler ou imprimir endereços.
function filter() {
  if (sessionStorage.restore) return;
  const set=RTCPeerConnection.prototype.setRemoteDescription;
  window.offers=0;
  RTCPeerConnection.prototype.addIceCandidate=async()=>{};
  RTCPeerConnection.prototype.setRemoteDescription=function(description){
    offers++;
    return set.call(this,{type:description.type,sdp:description.sdp.replace(/^a=candidate:.*\r?\n/gm,'')});
  };
  const send=window.fetch;
  window.lost=0;
  window.offline=true;
  window.fetch=(url,options)=>{
    if (offline && String(url).endsWith('bootstrap.php') && options?.body) {
      const p=JSON.parse(options.body).payload;
      if (p) {
        const r=JSON.parse(atob(p));
        if (r.action==='relay') {
          lost++;
          return Promise.resolve(Response.json({v:1,ok:true,nonce:r.nonce,queued:true}));
        }
      }
    }
    return send(url,options);
  };
}
const [chrome,server]=await Promise.all([browser(),php()]);
try {
  const [a,b]=await Promise.all([0,1].map(()=>chrome.tab(server.url,undefined,'('+filter.toString()+')()')));
  const pair=async()=>Promise.all([a.state(),b.state()]);
  await until(async()=> (await pair()).every(s=>s?.active.length===1),'presença de ambos');
  await until(async()=> (await a.run('offers && lost')) && (await b.run('offers && lost')),'sinalização e entrega simulada');
  const [left,right]=await pair();
  assert.deepEqual([left.onlinePeers,right.onlinePeers],[[],[]]);
  console.log('OK mesmo bootstrap e sinalização trocada sem confirmar um nó ausente');
  await b.run('window.incoming=[];ZypayP2P.onMessage(m=>incoming.push(m));offline=false');
  await a.run('offline=false');
  await until(async()=> (await pair()).every(s=>s.assisted.length===1 && !s.connected.length),
    'conexão cifrada sem rota ICE',40000);
  const dest=right.id;
  const receipt=await a.run(`ZypayP2P.send('${dest}',{text:'canal verificado'})`);
  assert.equal(receipt.route,'bootstrap');
  assert.deepEqual(await b.run('incoming.map(m=>m.payload)'),[{text:'canal verificado'}]);
  assert.equal(await a.run(`import('./p2p/app.js').then(m=>m.sendDirect('${dest}',{})).then(()=>true,()=>false)`),false);
  console.log('OK conexão assistida, mensagem entregue uma vez e separação de WebRTC');
  await Promise.all([a,b].map(t=>t.run('sessionStorage.restore="1"')));
  await Promise.all([a,b].map(t=>t.cmd('Page.reload')));
  await delay(1000);
  await until(async()=> (await pair()).every(s=>s?.connected.length===1 && !s.assisted.length),'WebRTC restaurado',45000);
  const after=await pair();
  assert.deepEqual(after.map(s=>s.onlinePeers),[[right.id],[left.id]]);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK retorno de WebRTC, sem contagem duplicada');
} finally {await chrome.close();server.close();}
