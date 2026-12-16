import assert from 'node:assert/strict';
import { browser, php, until, delay } from './chrome.mjs';

const web = await php();
const chrome = await browser();
const init = "window.RTCPeerConnection=undefined; window.inbox=[]; addEventListener('load',()=>window.ZypayP2P?.onMessage(m=>inbox.push(m)))";
const slow = { offline: false, latency: 220, downloadThroughput: 128000, uploadThroughput: 64000, connectionType: 'cellular3g' };
try {
  const sender = await chrome.tab(web.url, undefined, init);
  const other = await chrome.tab(web.url, undefined, init);
  await until(async () => (await sender.state())?.active.length && (await other.state())?.active.length, 'presença');
  const to = (await other.state()).id, self = (await sender.state()).id;
  await sender.cmd('Network.enable');
  await other.cmd('Network.enable');
  await other.cmd('Network.emulateNetworkConditions', slow);
  await sender.cmd('Network.emulateNetworkConditions', { ...slow, offline: true });
  await sender.run('void ZypayP2P.send("' + to + '",{ marker: "conteúdo local reservado" }).catch(()=>{})');
  await until(async () => (await sender.state()).pending === 1, 'entrada persistente');
  const stored = await sender.run("(async()=>{const name=(await indexedDB.databases()).find(d=>d.name.startsWith('Zypay2-P2P:')).name;return new Promise(resolve=>{const r=indexedDB.open(name);r.onsuccess=()=>{const q=r.result.transaction('outbox').objectStore('outbox').getAll();q.onsuccess=()=>{const [m]=q.result;resolve({id:m.id,encrypted:m.cipher instanceof ArrayBuffer && !JSON.stringify(m).includes('reservado')});r.result.close()}}})})()");
  assert.ok(stored.encrypted);
  await sender.cmd('Page.navigate', { url: 'about:blank' });
  await delay(750);
  assert.equal(await other.run('inbox.length'), 0);
  await sender.cmd('Network.emulateNetworkConditions', slow);
  await sender.cmd('Page.navigate', { url: web.url });
  await until(async () => (await other.run('inbox.length')) === 1, 'retomada do envio');
  await until(async () => (await sender.state())?.pending === 0, 'confirmação após retorno');
  assert.equal((await sender.state()).id, self);
  const [msg] = await other.run('inbox');
  assert.equal(msg.id, stored.id);
  assert.equal(msg.payload.marker, 'conteúdo local reservado');
  assert.equal(msg.from, self);
  assert.equal(msg.route, 'bootstrap');
  assert.ok((await sender.state()).quality[web.url+'p2p/bootstrap.php'].rtt > 100);
  console.log('OK queda, fechamento da página e entrega do mesmo ID após retorno em conexão limitada');
  assert.deepEqual(chrome.errors, []);
  if (process.argv.includes('--stun')) {
    // Somente o servidor STUN do cliente. Não armazena nem imprime endereços ICE.
    const tab = await chrome.tab('about:blank');
    const result = await tab.run("new Promise(resolve=>{const pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.l.google.com:19302'}]});const types=new Set();const done=()=>{pc.close();resolve([...types])};pc.onicecandidate=e=>e.candidate?types.add(e.candidate.type):done();pc.createDataChannel('test');pc.createOffer().then(o=>pc.setLocalDescription(o));setTimeout(done,12000)})");
    console.log('Tipos de candidatos ICE no teste externo', result);
  }
} finally {
  web.close();
  await chrome.close();
}
