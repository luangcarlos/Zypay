import { panel, editBootstrap } from './ui.mjs';
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { php, browser, until, delay } from './chrome.mjs';
import { isolatedApache } from './apache.mjs';
import { advertise, signedRequest, encryptMessage, decryptMessage, verifyCard } from '../p2p/protocol.js';

// Gera a mesma prova que o navegador, usando o SHA-256 síncrono do Node para a carga.
async function client() {
  const keypair = (name, usage) => crypto.subtle.generateKey({ name, namedCurve: 'P-256' }, false, usage);
  const signing = await keypair('ECDSA', ['sign', 'verify']);
  const exchange = await keypair('ECDH', ['deriveBits']);
  const pub = async pair => Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey));
  const bytes = await pub(signing);
  const id = hash('sha256', bytes);
  let work = 0;
  while (!hash('sha256', 'zy2-work-v1:' + id + ':' + work).startsWith('000')) work++;
  return { id, key: bytes.toString('base64'), dh: (await pub(exchange)).toString('base64'),
    privateKey: signing.privateKey, secret: exchange.privateKey, work, session: crypto.randomUUID() };
}

async function request(url, me, action = 'sync', fields = {}, expected = 200) {
  const card = await advertise(me, url);
  const { body, nonce } = await signedRequest(me, url, { action, session: me.session, card, ...fields });
  const result = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  const data = await result.json();
  assert.equal(result.status, expected,'HTTP '+result.status+' em '+action);
  if (expected === 200) {
    assert.equal(data.nonce, nonce);
    if (data.peers) assert.ok(data.peers.length <= 128 && data.ids.length <= 128);
  }
  return data;
}

const clients = [];
const count = 640;
for (let i = 0; i < count; i++) clients.push(await client());
const quota = await php(0, { ZYPAY_JOIN_BURST: '2' });
try {
  const url = quota.url + 'p2p/bootstrap.php';
  await request(url, clients[0]);
  await request(url, clients[1]);
  await request(url, clients[2], 'sync', {}, 429);
  await request(url, clients[1]);
  console.log('OK limite de identidades por origem preserva renovação');
} finally { quota.close(); }

// Os 640 perfis usam o mesmo IP somente neste processo de teste.
const env = { ZYPAY_IP_BURST: '5000', ZYPAY_JOIN_BURST: '1000', ZYPAY_SUBNET_JOIN_BURST: '1000', ZYPAY_IDS_PER_HOUR: '2000' };
const windowed=process.argv.includes('--window');
if (windowed) env.ZYPAY_DIRECTORY_WINDOW='1';
const ring=clients.map(c=>c.id).sort();
const server = process.argv.includes('--apache') ? await isolatedApache(env) : await php(0, env);
const url = server.url + 'p2p/bootstrap.php';
try {
  async function round(label, fields) {
    const started = performance.now(), times = [];
    let next = 0;
    await Promise.all(Array.from({ length: 12 }, async () => {
      while (next < count) {
        const me = clients[next++], start = performance.now();
        const page = await request(url, me, 'sync', { ...fields, after: me.after || '' });
        if (fields.window) {
          const at=ring.indexOf(me.id), expected=[];
          for(let j=-8;j<=8;j++) if(j)expected.push(ring[(at+j+count)%count]);
          assert.ok(page.compact && page.next===null);
          assert.deepEqual(page.ids,expected.sort());
          assert.deepEqual(page.peers.map(c=>c.id),page.ids);
        }
        else if (fields.inboxOnly) assert.ok(page.inboxOnly && !page.ids && !page.peers);
        else me.after = page.next;
        times.push(performance.now() - start);
      }
    }));
    times.sort((a,b) => a-b);
    const seconds = (performance.now() - started) / 1000;
    console.log(label, count, seconds.toFixed(2), 's,', Math.round(count/seconds), 'req/s, p95', Math.round(times[Math.floor(.95*count)]), 'ms');
  }
  await round('Registros', windowed?{inboxOnly:true}:{});
  const first = clients[0], last = clients.at(-1);
  const start = (await request(url, first, 'directory')).serverTime;
  await round('Renovações', windowed?{window:true}:{since:start});
  if (process.argv.includes('--inbox')) await round('Somente caixa e presença',{inboxOnly:true});
  if (process.argv.includes('--sustain')) {
    const started = performance.now();
    for (let i = 1; i <= 5; i++) {
      await delay(Math.max(0, started + 8500*i - performance.now()));
      await round('Ciclo ' + i, windowed?{window:true}:{since:start});
    }
  }
  const catalog = new Map();
  let after = '', pages = 0;
  do {
    const data = await request(url, first, 'directory', { after });
    assert.equal(data.peers.length, data.ids.length);
    for (const card of data.peers) {
      assert.ok(!catalog.has(card.id) && card.id !== first.id);
      catalog.set(card.id, card);
    }
    after = data.next;
    pages++;
    assert.ok(pages < 10);
  } while (after);
  assert.equal(catalog.size, count - 1);
  assert.ok(await verifyCard(catalog.get(last.id)));
  const packet = await encryptMessage(first, last, { test: count });
  await request(url, first, 'relay', { packet });
  const incoming = (await request(url, last)).messages[0];
  assert.deepEqual(await decryptMessage(last, first, incoming.packet), { test: count });
  console.log('OK', catalog.size, 'outros IDs ativos em', pages, 'páginas e entrega cifrada do primeiro ao último');
  if (process.argv.includes('--chrome')) {
    const web = await php();
    const chrome = await browser();
    try {
      const tab = await chrome.tab(web.url, undefined, 'window.RTCPeerConnection = undefined');
      await until(async () => (await tab.state())?.status === 'online', 'cliente');
      await panel(tab);
      await editBootstrap(tab, url);
      const wanted=windowed?16:count;
      await until(async () => (await tab.state()).active.length === wanted, 'leitura de diretório pelo Chrome', 22000);
      assert.equal((await tab.state()).registered, wanted);
      assert.deepEqual(chrome.errors, []);
      console.log('OK participante 641 no Chrome com',wanted,'IDs na resposta');
    } finally { await chrome.close(); web.close(); }
  }
} finally { await server.close(); }
