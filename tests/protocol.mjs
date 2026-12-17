import assert from 'node:assert/strict';
import {
  advertise, newIdentity, signedRequest, verifyCard, encryptSignal, decryptSignal, encryptMessage, decryptMessage
} from '../p2p/protocol.js';
import { targets, MAX_LINKS, MIN_LINKS } from '../p2p/topology.js';
import { php } from './chrome.mjs';

for (const size of [...Array.from({ length: 100 }, (_, i) => i + 1), 511, 512]) {
  const ids = Array.from({ length: size }, (_, i) => 'peer' + i);
  const plans = new Map(ids.map(id => [id, targets(id, ids.filter(other => other !== id))]));
  for (const [id, { preferred, reserve }] of plans) {
    assert.ok(preferred.size <= MAX_LINKS && preferred.size >= Math.min(MIN_LINKS, size - 1));
    if (size <= 6) assert.equal(preferred.size, size - 1);
    assert.equal(new Set([id, ...preferred, ...reserve]).size, size);
    for (const peer of preferred) assert.ok(plans.get(peer).preferred.has(id));
  }
}
console.log('OK topologia simétrica de 1 a 100, 511 e 512 participantes');
for (const size of [17,18,73,640,2488]) {
  const ids=Array.from({length:size},(_,i)=>i.toString(16).padStart(64,'0'));
  for(let i=0;i<size;i++) {
    const near=Array.from({length:16},(_,j)=>ids[(size+i+(j<8?j-8:j-7))%size]);
    const {preferred}=targets(ids[i],near,true);
    assert.deepEqual(preferred,new Set([-2,-1,1,2].map(d=>ids[(i+d+size)%size])));
  }
}
console.log('OK vizinhos recíprocos nas janelas do anel, incluindo as extremidades');

const server = await php();
try {
  const url = server.url + 'p2p/bootstrap.php';
  globalThis.location = new URL(url);
  const { endpoint } = await import('../p2p/bootstrap.js');
  assert.equal(endpoint(url), url);
  assert.equal(endpoint('https://example.org/'), 'https://example.org/p2p/bootstrap.php');
  for (const bad of ['http://example.org/bootstrap.php', 'https://u:p@example.net/bootstrap.php',
    'https://example.org/bootstrap.php?key=123', 'https://192.168.1.2/bootstrap.php',
    'https://example.org/other.php', 'data:text/plain,test']) assert.equal(endpoint(bad), null);

  const a = await newIdentity(), b = await newIdentity();
  assert.equal(a.privateKey.extractable || a.secret.extractable, false);
  const cardA = await advertise(a, url), cardB = await advertise(b, url);
  assert.deepEqual(await verifyCard(cardA), cardA);
  assert.equal(await verifyCard({ ...cardA, dh: b.dh }), null);
  assert.equal(await verifyCard({ ...cardA, via: 'https://example.org/bootstrap.php' }), null);
  const message = { type: 'offer', ticket: crypto.randomUUID(), sdp: 'sdp:amostra' };
  const packet = await encryptSignal(a, cardB, message);
  assert.deepEqual(await decryptSignal(b, cardA, packet), message);
  assert.ok(!JSON.stringify(packet).includes(message.sdp));
  await assert.rejects(decryptSignal(b, cardA, { ...packet, at: packet.at + 1 }));
  await assert.rejects(decryptSignal(b, cardA, { ...packet, data: packet.data.slice(4) }));
  await assert.rejects(decryptSignal(a, cardB, packet));
  const {Network}=await import('../p2p/network.js');
  const {Link}=await import('../p2p/rtc.js');
  const candidates=[],offers=[];
  const receiver={
    rtcAvailable:true,identity:b,id:b.id,cards:new Map([[a.id,cardA]]),
    links:new Map(),seen:new Map(),earlyIce:new Map(),quality:{blocked:()=>false},
    bootstrap:{enabled:true,session:crypto.randomUUID()},plan:()=>({}),
    reserve:()=>({current:()=>true,addCandidates:raw=>candidates.push(raw),negotiate:s=>offers.push(s)})
  };
  const deliver=async msg=>Network.prototype.receiveSignal.call(receiver,await encryptSignal(a,cardB,msg));
  for(const mode of ['normal','session','ticket','expired']) {
    candidates.length=0;
    const batch={...message,type:'ice',sdp:'[]'};
    await deliver(batch);
    await deliver(batch);
    if(mode==='session') receiver.bootstrap.session=crypto.randomUUID();
    if(mode==='expired') receiver.earlyIce.get(a.id).until=Date.now()-1;
    await deliver(mode==='ticket'?{...message,ticket:crypto.randomUUID()}:message);
    assert.deepEqual(candidates,mode==='normal'?['[]']:[]);
    assert.equal(receiver.earlyIce.size,0);
  }
  assert.equal(offers.length,4);
  let drops=0;
  const probe={node:{quality:{failure(){}}},drop(){drops++;},send(){}};
  for(const t of [0,15000,30000,180000,195000,210000]) Link.prototype.measure.call(probe,t);
  assert.equal(drops,0);
  Link.prototype.measure.call(probe,225000);
  assert.equal(drops,1);
  console.log('OK ICE adiantado, repetição, troca de sessão, ticket, expiração e canal suspenso');
  const content = { kind: 'data', id: crypto.randomUUID(), payload: { text: 'conteúdo reservado' } };
  const envelope = await encryptMessage(a, cardB, content);
  assert.deepEqual(await decryptMessage(b, cardA, envelope), content);
  assert.ok(!JSON.stringify(envelope).includes(content.payload.text));
  await assert.rejects(decryptSignal(b, cardA, envelope));
  await assert.rejects(decryptMessage(b, cardA, packet));
  await assert.rejects(decryptMessage(b, cardA, { ...envelope, data: envelope.data.slice(4) }));
  await assert.rejects(decryptMessage(b, cardA, { ...envelope, at: Date.now() - 46000 }));
  await assert.rejects(decryptMessage(b, cardA, { ...envelope, to: a.id }));
  console.log('OK assinaturas, destino e integridade da sinalização cifrada');

  const session = crypto.randomUUID();
  const post = async ({ body }, status = 200) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(r.status, status);
    return r.json();
  };
  const sync = (peer, card, acks = []) => signedRequest(peer, url, { action: 'sync', session, card, acks });
  const initial = await sync(a, cardA);
  assert.equal((await post(initial)).peers.length, 0);
  await post(initial, 409);
  await post(await sync(b, cardA), 401);
  await post(await sync(a, { ...cardA, dh: cardB.dh }), 401);
  assert.deepEqual((await post(await sync(b, cardB))).peers, [cardA]);
  await post(await signedRequest(a, url, { action: 'signal', session, card: cardA, packet }));
  const delivered = (await post(await sync(b, cardB))).signals;
  assert.deepEqual(delivered[0].packet, packet);
  assert.deepEqual((await post(await sync(b, cardB))).signals, delivered);
  assert.deepEqual((await post(await sync(b, cardB, [delivered[0].token]))).signals, []);
  const relay = packet => signedRequest(a, url, { action: 'relay', session, card: cardA, packet });
  await post(await relay({ ...envelope, from: b.id }), 400);
  await post(await relay({ ...envelope, data: 'A'.repeat(12292) }), 400);
  await post(await relay({ ...envelope, at: Date.now() - 60000 }), 400);
  await post(await relay({ ...envelope, to: '1'.repeat(64) }), 404);
  const request = await relay(envelope);
  assert.equal((await post(request)).queued, true);
  await post(request, 409);
  await post(await relay(envelope));
  const inbox = await post(await sync(b, cardB));
  assert.equal(inbox.messages.length, 1);
  const quick = await post(await signedRequest(b,url,{action:'sync',session,card:cardB,inboxOnly:true}));
  assert.equal(quick.inboxOnly,true);
  assert.ok(!('peers' in quick) && !('ids' in quick));
  assert.deepEqual(quick.messages,inbox.messages);
  assert.deepEqual(inbox.messages[0].packet, envelope);
  assert.deepEqual(inbox.signals, []);
  const messageAcks = [inbox.messages[0].token];
  const ack = (peer, card) => signedRequest(peer, url, { action: 'sync', session, card, messageAcks });
  assert.deepEqual((await post(await ack(a, cardA))).messages, []);
  assert.deepEqual((await post(await sync(b, cardB, messageAcks))).messages, inbox.messages);
  assert.deepEqual((await post(await ack(b, cardB))).messages, []);
  for (let i = 0; i < 12; i++) await post(await relay(await encryptMessage(a, cardB, content)));
  // Um remetente ocupa no máximo 12 das 16 vagas. Outro nó ainda alcança o destinatário.
  await post(await relay(await encryptMessage(a, cardB, content)), 429);
  const c = await newIdentity(), cardC = await advertise(c, url);
  const relayC = packet => signedRequest(c, url, { action: 'relay', session, card: cardC, packet });
  for (let i = 0; i < 4; i++) await post(await relayC(await encryptMessage(c, cardB, content)));
  await post(await relayC(await encryptMessage(c, cardB, content)), 429);
  await post(await relay(envelope), 429);
  await post(await signedRequest(a, url, { action: 'signal', session, card: cardA, packet }));
  const full = await post(await sync(b, cardB));
  assert.equal(full.messages.length, 16);
  assert.equal(full.signals.length, 1);
  console.log('OK fila independente, limite por destino e por remetente, deduplicação e confirmação exclusiva do destinatário');
  await post(await signedRequest(a, url, { action: 'leave', session: crypto.randomUUID(), card: cardA }));
  assert.equal((await post(await sync(b, cardB))).peers.length, 1);
  await post(await signedRequest(a, url, { action: 'leave', session, card: cardA }));
  assert.equal((await post(await sync(b, cardB))).peers.length, 0);
  console.log('OK PHP, autenticação, repetição, fila com confirmação e saída por sessão');
} finally {
  server.close();
}
