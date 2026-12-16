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
  for (let i = 0; i < 16; i++) await post(await relay(await encryptMessage(a, cardB, content)));
  await post(await relay(envelope), 429);
  await post(await signedRequest(a, url, { action: 'signal', session, card: cardA, packet }));
  const full = await post(await sync(b, cardB));
  assert.equal(full.messages.length, 16);
  assert.equal(full.signals.length, 1);
  console.log('OK fila independente, limite por destino, deduplicação e confirmação exclusiva do destinatário');
  await post(await signedRequest(a, url, { action: 'leave', session: crypto.randomUUID(), card: cardA }));
  assert.equal((await post(await sync(b, cardB))).peers.length, 1);
  await post(await signedRequest(a, url, { action: 'leave', session, card: cardA }));
  assert.equal((await post(await sync(b, cardB))).peers.length, 0);
  console.log('OK PHP, autenticação, repetição, fila com confirmação e saída por sessão');
} finally {
  server.close();
}
