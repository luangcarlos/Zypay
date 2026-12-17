import { panel, editBootstrap } from './ui.mjs';
import assert from 'node:assert/strict';
import { browser, php, until, delay } from './chrome.mjs';

// Observação só no perfil de teste. Mantém o PHP e os canais WebRTC reais.
// As opções de descarte simulam um link que aceita send() mas perde o pacote.
function observe() {
  window.trace = { http: [], rtc: [], inbox: [] };
  const fetch = window.fetch;
  window.fetch = (url, options) => {
    if (options?.body && String(url).endsWith('/bootstrap.php')) {
      const envelope = JSON.parse(options.body);
      if (envelope.probe) return fetch(url, options);
      const req = JSON.parse(atob(envelope.payload));
      if (req.action === 'relay') {
        trace.http.push({ url, packet: req.packet });
        if (trace.dropHTTP) return Promise.reject(Error('Recibo perdido no teste'));
      }
    }
    return fetch(url, options);
  };
  const send = RTCDataChannel.prototype.send;
  RTCDataChannel.prototype.send = function (raw) {
    const msg = JSON.parse(raw);
    if (msg.type === 'message') {
      trace.rtc.push(msg);
      if (trace.dropAll || (trace.dropDirect && msg.ttl === 0)) return;
    }
    return send.call(this, raw);
  };
  // A PWA pode terminar de verificar os módulos após o evento load.
  const listen=()=>{
    if (!window.ZypayP2P) return setTimeout(listen,20);
    ZypayP2P.onMessage(msg=>trace.inbox.push(msg));
    trace.ready=true;
  };
  listen();
}

const init = '(' + observe.toString() + ')();';

const chrome = await browser();
const servers = [];
const deliver = (sender, id, payload) =>
  sender.run('ZypayP2P.send(' + JSON.stringify(id) + ',' + JSON.stringify(payload) + ')');
const received = tab => tab.run('trace.inbox');
async function app(url, extra = '') {
  const tab = await chrome.tab(url, undefined, init + extra);
  await until(async () => (await tab.state())?.status === 'online' && await tab.run('trace.ready'), 'registro PHP');
  return tab;
}

try {
  const main = await php();
  servers.push(main);
  const [a, b, c] = await Promise.all([app(main.url), app(main.url), app(main.url)]);
  await until(async () => (await Promise.all([a.state(), b.state(), c.state()])).every(s => s.connected.length === 2), 'três canais');
  const from = (await a.state()).id, to = (await b.state()).id;
  const direct = await deliver(a, to, { marker: 'via-direta' });
  assert.equal(direct.route, 'direct');
  assert.deepEqual(await received(b), [{ from, id: direct.id, route: 'direct',live:false, payload: { marker: 'via-direta' } }]);
  assert.equal(await c.run('trace.rtc.length'), 0);
  assert.equal(await a.run('trace.http.length'), 0);
  console.log('OK envio dirigido por WebRTC, sem cópia para vizinho ou servidor');

  await a.run('trace.dropDirect = true');
  const peer = await deliver(a, to, { marker: 'conteudo-p2p' });
  assert.equal(peer.route, 'peer');
  assert.deepEqual((await received(b))[1], { from, id: peer.id, route: 'peer',live:false, payload: { marker: 'conteudo-p2p' } });
  assert.equal((await received(c)).length, 0);
  const middle = await c.run('trace.rtc');
  assert.ok(middle.some(m => m.packet.from === from && m.packet.to === to));
  assert.ok(!JSON.stringify(middle).includes('conteudo-p2p'));
  for (const tab of [a, b, c]) assert.equal(await tab.run('trace.http.length'), 0);
  console.log('OK falha direta, retransmissão cifrada por terceiro nó, sem PHP');

  await a.run('trace.dropDirect = false; trace.rtc = []');
  await b.run('trace.dropAll = true');
  // A entrega direta funciona. Suprimimos a volta dos recibos via WebRTC.
  const recovered = await deliver(a, to, { marker: 'somente-uma-vez' });
  assert.equal(recovered.route, 'direct');
  assert.equal((await received(b)).filter(m => m.id === recovered.id).length, 1);
  assert.equal((await received(c)).length, 0);
  const attempts = await a.run('trace');
  assert.equal(attempts.http.length, 1);
  assert.ok(attempts.rtc.some(m => m.ttl === 0) && attempts.rtc.some(m => m.ttl > 0));
  assert.ok(attempts.rtc.every(m => m.packet.iv === attempts.http[0].packet.iv));
  assert.equal(await b.run('trace.http.length'), 1);
  assert.ok(!JSON.stringify(attempts.http).includes('somente-uma-vez'));
  console.log('OK perda de recibos nas duas rotas WebRTC, nova confirmação pelo PHP, sem entrega duplicada');
  await Promise.all([a.close(), b.close(), c.close()]);

  const server = await php();
  servers.push(server);
  const left = await app(server.url, 'window.RTCPeerConnection = undefined;');
  const right = await app(server.url, "window.RTCPeerConnection = class {constructor(){throw Error('WebRTC bloqueado')}};");
  await until(async () => (await left.state()).active.length && (await right.state()).active.length, 'diretório sem WebRTC');
  await panel(left);
  const dest = (await right.state()).id;
  await until(async()=> (await left.state()).assisted.includes(dest) &&
    (await right.state()).assisted.includes((await left.state()).id), 'sessão confirmada nos dois sentidos');
  assert.equal(await left.run("document.getElementById('p2pConnected').textContent"), '1');
  assert.match(await left.run("document.getElementById('p2pAvailability').textContent"),/WebRTC direto: 0 · Via bootstrap: 1/);
  assert.equal((await left.state()).connected.length,0);
  assert.equal(await left.run("document.getElementById('p2pSend').disabled"), false);
  await left.run("document.getElementById('p2pSend').click()");
  await until(async () => (await left.state()).logs.some(l => l.includes('Entrega confirmada') && l.includes('bootstrap PHP')), 'confirmação pelo PHP');
  assert.ok((await right.state()).logs.some(l => l.includes('Recebido de') && l.includes('bootstrap PHP')));
  assert.equal((await left.state()).slots + (await right.state()).slots, 0);
  console.log('OK mensagem pelo botão com WebRTC indisponível e zero canais diretos');

  const mirror = await chrome.tab(server.url, left.browserContextId, init);
  await until(async () => (await mirror.state())?.id === (await left.state()).id, 'aba espelho');
  const payload = { marker: 'texto-privado-ç', itens: [1, 2, 3] };
  const phpReceipt = await deliver(mirror, dest, payload);
  assert.equal(phpReceipt.route, 'bootstrap');
  assert.deepEqual((await received(right))[0].payload, payload);
  assert.ok(!JSON.stringify(await left.run('trace.http')).includes(payload.marker));
  assert.ok(!(await right.state()).logs.join('').includes(payload.marker));
  await assert.rejects(deliver(left, dest, 'ã'.repeat(4097)), /8 KiB/);
  await assert.rejects(deliver(left, 'f'.repeat(64), 'inválido'), /desconhecido/);
  console.log('OK API pela aba espelho, conteúdo JSON, validação de destino e tamanho em bytes');

  await right.run('trace.dropHTTP = true');
  const pending = deliver(left, dest, { marker: 'recarga' });
  await until(async () => (await received(right)).some(m => m.payload.marker === 'recarga'), 'primeira entrega');
  await delay(500);
  await right.cmd('Page.reload');
  await until(async () => (await right.state())?.status === 'online' && await right.run('trace.ready'), 'reabertura sem WebRTC');
  const resent = await pending;
  assert.equal(resent.route, 'bootstrap');
  assert.equal((await received(right)).length, 0);
  assert.ok(await right.run('trace.http.length > 0'));
  console.log('OK segunda tentativa após recarga, sem repetir o evento graças ao IndexedDB');

  const other = await php();
  servers.push(other);
  const alternate = other.url + 'p2p/bootstrap.php';
  await panel(right);
  await editBootstrap(right, alternate);
  await until(async () => {
    const s = await right.state();
    return s.host === alternate && s.status === 'online';
  }, 'troca de bootstrap sem WebRTC');
  const across = await deliver(right, (await left.state()).id, { marker: 'entre-servidores' });
  assert.equal(across.route, 'bootstrap');
  await delay(200);
  assert.equal((await received(left)).length, 1);
  assert.equal((await received(mirror))[0].id, across.id);
  assert.equal(await left.run('trace.http.at(-1).url'), alternate);
  assert.ok((await left.state()).bootstraps.includes(alternate));
  console.log('OK dois bootstraps, entrega e recibo entre servidores, sem canais WebRTC');

  await right.run('trace.dropHTTP = true');
  await assert.rejects(deliver(left, dest, 'sem confirmação'), /Sem confirmação do destinatário/);
  assert.equal((await received(right)).filter(m => m.payload === 'sem confirmação').length, 1);
  console.log('OK a fila PHP sozinha não produz sucesso quando faltam os recibos');
  assert.deepEqual(chrome.errors, []);
} finally {
  for (const server of servers) server.close();
  await chrome.close();
}
