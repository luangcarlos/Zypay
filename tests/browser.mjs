import { panel, editBootstrap } from './ui.mjs';
import assert from 'node:assert/strict';
import { browser, php, until, delay } from './chrome.mjs';

const servers = [], tabs = [];
const chrome = await browser();
let peak = 0;
async function states() {
  const all = await Promise.all(tabs.map(t => t.state()));
  for (const s of all) {
    if (!s?.id) continue;
    peak = Math.max(peak, s.slots);
    assert.ok(s.connected.length <= s.slots && s.slots <= 5, 'Excesso de canais');
    assert.ok(!s.connected.includes(s.id));
    assert.equal(new Set(s.connected).size, s.connected.length);
  }
  return all;
}
async function waitFor(predicate, label, timeout) {
  const all = await until(async () => {
    const current = await states();
    return current.every(s => s?.id) && predicate(current) && current;
  }, label, timeout);
  console.log('OK', label, all.map(s => s.connected.length));
  return all;
}
const mutual = all => all.every(s => s.connected.every(id => all.find(other => other.id === id)?.connected.includes(s.id)));
const complete = all => mutual(all) && all.every(s => s.connected.length === all.length - 1);

try {
  const main = await php();
  servers.push(main);
  const backup = await php();
  servers.push(backup);
  const backupURL = backup.url + 'p2p/bootstrap.php';
  tabs.push(await chrome.tab(main.url));
  const [initial] = await waitFor(all => all[0].status === 'online', 'início automático');
  assert.equal(initial.registered, 0);
  assert.equal(initial.bootstraps.length, 2);
  tabs.push(await chrome.tab(main.url));
  await waitFor(complete, 'dupla WebRTC');
  tabs.push(await chrome.tab(main.url));
  const three = await waitFor(complete, 'três perfis, dois vizinhos por nó');
  const first = tabs[0];
  await panel(first);
  await delay(200);
  assert.deepEqual(await first.run("['p2pBoot','p2pRegistered','p2pConnected','p2pState'].map(id=>document.getElementById(id).textContent)"),
    ['2', '2', '2', 'Bootstrap alternativo conectado']);
  assert.equal(await first.run("document.getElementById('p2pDot').classList.contains('online') && !document.getElementById('p2pSend').disabled"), true);
  await first.run("document.getElementById('p2pSend').click()");
  const token = (await first.state()).logs.findLast(l => l.includes('Teste iniciado')).split('ZYPAY-TEST-')[1];
  assert.ok(token);
  await waitFor(all => all.slice(1).every(s => s.logs.some(l => l.includes('Recebido') && l.includes(token))), 'mensagem recebida por dois canais');
  const secondTab = await chrome.tab(main.url, first.browserContextId);
  await until(async () => (await secondTab.state())?.connected.length === 2, 'aba espelho');
  assert.equal((await secondTab.state()).id, initial.id);
  await secondTab.cmd('Page.bringToFront');
  await until(() => first.run('document.hidden'), 'aba responsável em segundo plano', 6000);
  await panel(secondTab);
  await secondTab.run("document.getElementById('p2pSend').click()");
  await waitFor(all => all[0].logs.filter(l => l.includes('Entrega confirmada') && l.includes('WebRTC direto')).length === 4 &&
    all.slice(1).every(s => s.logs.filter(l => l.includes('Recebido de')).length === 2),
    'entrega com a aba responsável em segundo plano');
  await secondTab.close();
  await first.run("document.getElementById('p2pConnect').click()");
  await waitFor(all => !all[0].enabled && complete(all), 'pausa manual preserva canais');
  await editBootstrap(first, backupURL);
  await waitFor(all => all[0].host === backupURL && all[0].status === 'online' &&
    all.every(s => s.bootstraps.includes(backupURL)) && complete(all), 'novo bootstrap propagado via canais');
  await first.run("document.querySelector('#dock button').click()");
  tabs.push(await chrome.tab(main.url));
  await waitFor(complete, 'quatro nós em dois bootstraps', 45000);
  backup.close();
  await waitFor(all => all.every(s => s.status === 'online' && s.host.startsWith(main.url)) && complete(all),
    'failover após encerramento real do PHP secundário');
  await first.cmd('Page.reload');
  await until(async () => (await first.state())?.logs?.filter(l => l.includes('Nó local')).length === 2, 'recarga');
  const reloaded = await first.state();
  assert.equal(reloaded.id, three[0].id);
  assert.ok(reloaded.bootstraps.includes(backupURL) && reloaded.registered === 3);
  assert.ok(reloaded.logs.some(l => l.includes(token)));
  await waitFor(complete, 'identidade, logs e diretório do IndexedDB após recarga', 50000);
  tabs.push(...await Promise.all(Array.from({ length: 3 }, () => chrome.tab(main.url))));
  const seven = await waitFor(all => mutual(all) && all.every(s => s.connected.length >= 4 && s.registered === 6) &&
    all.reduce((count, s) => count + s.connected.length, 0) === 34, 'sete nós, distribuição das conexões', 60000);
  const remote = seven.findIndex(s => s.id !== initial.id && !seven[0].connected.includes(s.id));
  await tabs[remote].run('window.incoming = []; ZypayP2P.onMessage(m => incoming.push(m)); void 0');
  const receipt = await first.run("ZypayP2P.send('" + seven[remote].id + "', { teste: 'sem canal direto' })");
  assert.equal(receipt.route, 'peer');
  assert.deepEqual(await tabs[remote].run('incoming.map(m => m.id)'), [receipt.id]);
  console.log('OK retransmissão entre dois nós sem canal direto na malha de sete');
  const victim = seven.findIndex((s, i) => i !== 0 && s.connected.length === 5);
  assert.ok(victim > 0);
  await tabs.splice(victim, 1)[0].close();
  const six = await waitFor(complete, 'remoção de um nó e reposição automática', 75000);
  assert.ok(six.every(s => s.registered === 6), 'histórico preservado');
  assert.ok(six.every(s => !s.connected.includes(seven[victim].id)));
  const newcomer = await chrome.tab(main.url);
  tabs.push(newcomer);
  await waitFor(all => all.at(-1).registered === 7 && all.at(-1).bootstraps.includes(backupURL),
    'novo participante recebe histórico de nó offline e bootstrap alternativo via WebRTC');
  await waitFor(all => mutual(all) && all.every(s => s.connected.length >= 4), 'malha após nova entrada', 45000);
  const replacement = await chrome.tab(main.url, first.browserContextId);
  await until(async () => (await replacement.state())?.connected.length >= 3, 'estado na aba espelho');
  const priorStarts = (await first.state()).logs.filter(l => l.includes('Nó local')).length;
  await first.close();
  tabs[0] = replacement;
  await waitFor(all => all[0].id === initial.id && all[0].logs.filter(l => l.includes('Nó local')).length > priorStarts &&
    mutual(all) && all.every(s => s.connected.length >= 3), 'nova aba assume a identidade da aba encerrada', 60000);
  main.close();
  await waitFor(all => all.every(s => s.status !== 'online' && s.connected.length >= 3), 'nenhum bootstrap disponível');
  await panel(replacement);
  await replacement.run("document.getElementById('p2pSend').click()");
  const offlineToken = (await replacement.state()).logs.findLast(l => l.includes('Teste iniciado')).split('ZYPAY-TEST-')[1];
  assert.ok(offlineToken);
  await waitFor(all => all.slice(1).filter(s => s.logs.some(l => l.includes(offlineToken))).length >= 3,
    'entrega direta enquanto ambos os processos PHP estão desligados');
  servers.push(await php(main.port));
  await waitFor(all => all.every(s => s.status === 'online' && s.host.startsWith(main.url)) &&
    mutual(all) && all.every(s => s.connected.length >= 3), 'retorno automático após reiniciar o PHP', 60000);
  await Promise.all(tabs.splice(3).map(tab => tab.close()));
  await waitFor(all => complete(all) && all.every(s => s.registered === 7),
    'dois vizinhos ativos restantes e histórico de sete IDs', 60000);
  await replacement.run('document.querySelector(\'[data-action="p2pClear"]\').click()');
  assert.equal((await replacement.state()).logs.length, 0);
  assert.deepEqual(chrome.errors, []);
  console.log('Pico observado', peak, '• sem exceções JS');
} catch (e) {
  console.error((await states()).map(s => [s?.id?.slice(0, 6), s?.status, s?.registered,
    s?.connected?.map(x => x.slice(0, 6)), s?.slots, s?.logs?.slice(-5)]), chrome.errors);
  throw e;
} finally {
  for (const server of servers) server.close();
  await chrome.close();
}
