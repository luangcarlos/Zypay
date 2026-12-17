import assert from 'node:assert/strict';
import {php,browser,until} from './chrome.mjs';
import {advertise,newIdentity,signedRequest,verifyCard,encryptMessage,decryptMessage} from '../p2p/protocol.js';

// Três bits, oito diretórios. O índice local determina qual bit inverter.
const group=id=>Number.parseInt(id.slice(-1),16)&7;
const groups=Array.from({length:8},()=>[]);
while(groups.some(g=>g.length<4)){
  const me=await newIdentity();
  const peers=groups[group(me.id)];
  if (peers.length<4) peers.push({...me,session:crypto.randomUUID()});
}
const server=await php(0,{ZYPAY_DIRECTORY_BITS:'3',ZYPAY_JOIN_BURST:'64',ZYPAY_SUBNET_JOIN_BURST:'256',ZYPAY_IP_BURST:'500'});
const url=server.url+'p2p/bootstrap.php';
async function request(me,fields={}) {
  const card=await advertise(me,url);
  const {body}=await signedRequest(me,url,{action:'sync',card,session:me.session,...fields});
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body});
  assert.equal(response.status,200);
  return response.json();
}
try {
  for (const peers of groups) {
    peers.sort((a,b)=>a.id<b.id?-1:1);
    for (const me of peers) await request(me);
  }
  for(const peers of groups) for (const [i,me] of peers.entries()) {
    const {ids,peers:cards,bridge}=await request(me);
    const compact=await request(me,{window:true});
    assert.deepEqual(compact.ids,ids);
    assert.equal(compact.bridge?.id,bridge?.id);
    assert.deepEqual(ids,peers.filter(o=>o!==me).map(o=>o.id));
    assert.equal(cards.length,3);
    if (i===3) assert.equal(bridge,null);
    else {
      assert.equal(bridge.id,groups[group(me.id)^(1<<i)][i].id);
      assert.ok(await verifyCard(bridge));
    }
  }
  const a=groups[0][3],b=groups[7][3];
  const {found}=await request(a,{action:'directory',find:b.id});
  assert.equal((await verifyCard(found)).id,b.id);
  const packet=await encryptMessage(a,found,{text:'entre grupos'});
  await request(a,{action:'relay',packet});
  const [m]=(await request(b,{inboxOnly:true})).messages;
  assert.equal((await decryptMessage(b,m.card,m.packet)).text,'entre grupos');
  await request(b,{action:'leave'});
  assert.equal((await request(a,{action:'directory',find:b.id})).found,null);
  console.log('OK 8 grupos, 32 identidades, 12 pontes recíprocas, busca, entrega entre grupos e saída');
} finally {server.close();}

// Dois perfis reais. Seleciona uma identidade de teste de cada grupo antes
// de abrir o aplicativo para não depender do acaso na distribuição.
const [chrome,web]=await Promise.all([browser(),php(0,{ZYPAY_DIRECTORY_BITS:'1'})]);
try {
  const tabs=await Promise.all([0,1].map(async bit=>{
    const t=await chrome.tab(web.url+'manifest.webmanifest');
    await until(()=>t.run("location.pathname==='/manifest.webmanifest'"),'origem local');
    await t.run(`(async()=>{
      const {openStore}=await import('./p2p/store.js');
      const {newIdentity}=await import('./p2p/protocol.js');
      const store=await openStore();
      let me=store.identity;
      while ((parseInt(me.id.slice(-1),16)&1)!==${bit}) me=await newIdentity();
      await store.put('local','identity',me);
      store.close();
    })()`);
    await t.cmd('Page.navigate',{url:web.url});
    return t;
  }));
  const [a,b]=tabs;
  await until(async()=>(await a.state())?.connected.length && (await b.state())?.connected.length,'ponte entre dois grupos',45000);
  const target=(await b.state()).id;
  assert.deepEqual((await a.state()).connected,[target]);
  await b.run('window.received=[];ZypayP2P.onMessage(m=>received.push(m.live));void 0');
  await a.run(`ZypayP2P.send('${target}',{live:true})`);
  await a.run(`import('./p2p/app.js').then(m=>m.sendPeer('${target}',{}))`);
  await until(()=>b.run('received.length===2'),'entrega comum e sessão');
  assert.deepEqual(await b.run('received'),[false,true]);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK dois grupos no Chrome, WebRTC e distinção entre a caixa persistente e a sessão ao vivo');
} finally {await chrome.close();web.close();}
