// Reinício ICE de um canal aberto, com RTCPeerConnection simulado (teste lógico).
import assert from 'node:assert/strict';

class FakeChannel {
  constructor() { this.readyState = 'open'; }
  send() {}
  close() { this.readyState = 'closed'; }
}
class FakePC {
  constructor() {
    this.signalingState = 'stable';
    this.iceGatheringState = 'complete';
    this.connectionState = 'connected';
    this.iceConnectionState = 'connected';
    this.offers = [];
  }
  createDataChannel() { return this.dc = new FakeChannel(); }
  addEventListener() {}
  removeEventListener() {}
  async createOffer(options = {}) { this.offers.push(options); return { type: 'offer', sdp: 'v=0 oferta ' + this.offers.length }; }
  async createAnswer() { return { type: 'answer', sdp: 'v=0 resposta' }; }
  async setLocalDescription(d) { this.localDescription = d; this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'; }
  async setRemoteDescription(d) { this.remoteDescription = d; this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'; }
  async addIceCandidate() {}
  close() { this.connectionState = 'closed'; }
  state(value) { this.connectionState = this.iceConnectionState = value; this.onconnectionstatechange(); }
}
globalThis.RTCPeerConnection = FakePC;
const { Link } = await import('../p2p/rtc.js');

function node(id) {
  const n = {
    id, card: { via: 'https://x.example/p2p/bootstrap.php' }, cards: new Map(), links: new Map(), retry: new Map(),
    bootstrap: { roster: new Set() }, sessions: { upgrade() {} }, quality: { failure() {}, violation() {}, blocked: () => false },
    signals: [], logs: [], log(t) { this.logs.push(t); }, changed() {}, schedule() {},
    async signal(to, packet) { this.signals.push(packet); }
  };
  return n;
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const low = node('1'.repeat(64)), high = node('9'.repeat(64));
const a = new Link(low, high.id, 'ticket-1'), b = new Link(high, low.id, 'ticket-1');
low.links.set(high.id, a);
high.links.set(low.id, b);
for (const link of [a, b]) { link.opened = true; link.openedAt = Date.now(); }

// O canal aberto não é descartado ao falhar: o menor ID oferece reinício ICE.
a.pc.state('failed');
b.pc.state('failed');
await tick(); await tick();
assert.equal(low.links.get(high.id), a);
assert.ok(a.restarting && a.failedAt);
assert.deepEqual(a.pc.offers.at(-1), { iceRestart: true });
assert.equal(b.pc.offers.length, 0);
const offer = low.signals.at(-1);
assert.equal(offer.type, 'restart');
await b.restartAnswer(offer.sdp);
const answer = high.signals.at(-1);
assert.equal(answer.type, 'restart-answer');
// Oferta repetida recebe a mesma resposta, sem nova negociação.
await b.restartAnswer(offer.sdp);
assert.deepEqual(high.signals.at(-1), answer);
await a.restartDone(answer.sdp);
assert.equal(a.pc.signalingState, 'stable');
a.pc.state('connected');
assert.equal(a.failedAt, 0);
assert.equal(a.restarting, 0);
assert.equal(a.ready, true);
assert.ok(low.logs.some(t => t.startsWith('Rota WebRTC recuperada')));
console.log('OK canal aberto recupera a rota com reinício ICE, sem colisão de ofertas e com resposta idempotente');

// Antes da abertura, uma falha continua descartando a tentativa.
const c = new Link(low, '5'.repeat(64), 'ticket-2');
low.links.set(c.id, c);
c.pc.state('failed');
assert.equal(low.links.has(c.id), false);
console.log('OK negociação não aberta continua sendo descartada na falha');
