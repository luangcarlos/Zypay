import { iceServers } from './config.js';

function gather(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', changed);
      resolve();
    };
    const changed = () => { if (pc.iceGatheringState === 'complete') finish(); };
    const timer = setTimeout(finish, 6500);
    pc.addEventListener('icegatheringstatechange', changed);
  });
}

export class Link {
  constructor(node, id, ticket = crypto.randomUUID()) {
    this.node = node;
    this.id = id;
    this.ticket = ticket;
    this.pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
    this.deadline = Date.now() + (node.bootstrap.roster.size >= 512 ? 38000 : 26000);
    this.pc.onconnectionstatechange = () => {
      const state = this.pc.connectionState;
      if (state === 'failed' || state === 'closed') this.drop();
      if (state === 'disconnected') this.failedAt ||= Date.now();
      if (state === 'connected') this.failedAt = 0;
      this.node.changed();
    };
    // Identificador de canal negociado por ambos os lados. Nenhum canal adicional é aceito.
    const dc = this.dc = this.pc.createDataChannel('zy2', { negotiated: true, id: 0 });
    dc.onopen = () => {
      if (!this.current()) return;
      this.opened = true;
      this.node.retry.delete(id);
      this.measure(Date.now());
      this.node.log('Canal WebRTC aberto com ' + id.slice(0, 12) + '.');
      this.snapshot();
    };
    dc.onclose = dc.onerror = () => this.drop();
    this.queue = Promise.resolve();
    this.pending = 0;
    this.credits = 128;
    this.creditTime = Date.now();
    dc.onmessage = e => {
      const now = Date.now();
      this.credits = Math.min(128, this.credits + (now - this.creditTime) / 25);
      this.creditTime = now;
      if (typeof e.data !== 'string' || e.data.length > 48000 || --this.credits < 0 || this.pending >= 128) {
        this.violation();
        return this.drop();
      }
      this.pending++;
      this.queue = this.queue.then(() => {
        if (!this.current()) return;
        const msg = JSON.parse(e.data);
        if (msg.type === 'ping' && typeof msg.token === 'string' && msg.token.length === 36) {
          this.send({ type: 'pong', token: msg.token });
        } else if (msg.type === 'pong') {
          if (this.ping && this.ping === msg.token) {
            node.quality.sample(id, performance.now() - this.sentAt);
            this.ping = null;
            node.changed();
          }
        } else return node.receive(this, msg);
      }).catch(() => this.violation()).finally(() => this.pending--);
    };
  }

  current() { return this.node.links.get(this.id) === this; }
  get ready() { return this.dc.readyState === 'open' && !this.failedAt; }

  violation() {
    this.node.quality.violation(this.id);
    if (this.node.quality.blocked(this.id)) this.drop();
  }

  measure(now) {
    if (this.nextPing > now) return;
    if (this.ping) this.node.quality.failure(this.id);
    this.nextPing = now + 15000;
    this.ping = crypto.randomUUID();
    this.sentAt = performance.now();
    this.send({ type: 'ping', token: this.ping });
  }

  async negotiate(offer) {
    try {
      const pc = this.pc;
      if (offer) await pc.setRemoteDescription({ type: 'offer', sdp: offer });
      await pc.setLocalDescription(offer ? await pc.createAnswer() : await pc.createOffer());
      await gather(pc);
      if (!this.current()) return;
      const { type, sdp } = pc.localDescription;
      await this.node.signal(this.id, { ticket: this.ticket, type, sdp });
    } catch {
      this.drop();
    }
  }

  send(message) {
    if (!this.ready || this.dc.bufferedAmount > 512 * 1024) return false;
    try { this.dc.send(JSON.stringify(message)); return true; }
    catch { return false; }
  }

  // Envia inclusive os registros históricos quando um link abre. Paginação evita
  // pacotes grandes e permite escoar o buffer antes de continuar.
  async snapshot() {
    const cards = [this.node.card, ...this.node.cards.values()].filter(card =>
      card && Number.isInteger(card.work) && this.node.verified.has(card.via));
    const boots = [...this.node.verified];
    let batches = 0;
    while (this.current() && (cards.length || boots.length)) {
      if (!this.send({ type: 'directory', cards: cards.slice(-16), boots: boots.slice(-16) })) {
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      cards.splice(-16);
      boots.splice(-16);
      if (++batches % 8 === 0) await new Promise(resolve => setTimeout(resolve, 350));
    }
  }

  drop(retry = true) {
    if (!this.current()) return;
    const n = this.node;
    n.links.delete(this.id);
    this.dc.onclose = this.dc.onerror = this.pc.onconnectionstatechange = null;
    this.dc.close();
    this.pc.close();
    if (retry) {
      if (!this.opened || this.failedAt) n.quality.failure(this.id);
      n.retry.set(this.id, Date.now() + (this.opened ? 6500 : 14000) + Math.random() * 1500);
    }
    n.log((this.opened ? 'Canal encerrado com ' : 'Negociação encerrada com ') + this.id.slice(0, 12) + '.');
    n.schedule();
  }
}
