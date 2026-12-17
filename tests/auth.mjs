import assert from 'node:assert/strict';
import { argon2Sync } from 'node:crypto';
import { browser, php, until } from './chrome.mjs';
import { click, register, signIn, submit, waitFor } from './ui.mjs';

const chrome = await browser();
const server = await php();
const user = 'ana', pass = 'Café no jardim às cinco! 🍃', next = 'Mar7Lua!';
const login = '[data-show=login]';
const account = '[data-action="navigate|Conta"]';
const invalid = 'Usuário ou senha incorretos.';
const inspect = async t => t.run(`(async () => {
  const request = req => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const { name } = (await indexedDB.databases()).find(db => db.name.startsWith('Zypay2-Accounts:'));
  const db = await request(indexedDB.open(name));
  const entries = await request(db.transaction('accounts').objectStore('accounts').getAll());
  db.close();
  return entries.map(entry => ({ ...entry, hash: [...entry.hash], salt: [...entry.salt] }));
})()`);

async function reload(t) {
  await t.run('window.preReload = true');
  await t.cmd('Page.reload');
  await until(() => t.run("!window.preReload && !!document.getElementById('pass')").catch(() => false), 'recarga');
}
async function loggedOut(t) {
  await waitFor(t, '#pass');
  assert.equal(await t.run(`!!document.querySelector('#dock,#drawer,.wallet,#visualTools,dialog,#accountUser')`), false);
}
async function logOut(t) {
  await until(() => t.run("!document.getElementById('drawer')"), 'fechar menu');
  await click(t, '#theme');
  await click(t, '[data-action=logout]');
  await click(t, 'dialog [value=yes]');
  await loggedOut(t);
}
async function goToAccount(t) {
  await click(t, '#theme');
  await click(t, account);
  await waitFor(t, '#accountUser');
}

try {
  const t = await chrome.tab(server.url + '#Conta');
  await loggedOut(t);
  assert.equal(await t.run(`['enterAccount','navigate','openDrawer','access','accounts','accountPassword','marketSelect']
    .every(k => !(k in window))`), true);
  await t.run(`(() => {
    const b = document.createElement('button');
    b.dataset.action = 'navigate|Conta';
    document.body.classList.add('signed');
    document.body.append(b);
    b.click();
    b.remove();
    document.body.classList.remove('signed');
  })()`);
  await loggedOut(t);
  await click(t, '[data-show=recover]');
  assert.equal(await t.run("!!document.querySelector('#form .primary').getClientRects().length"),false);
  await t.run("document.getElementById('user').value='inexistente'; document.getElementById('user').dispatchEvent(new Event('input'))");
  await until(()=>t.run("document.querySelector('#error').textContent.includes('integrar o TextBee')"),'sem recuperação');
  assert.equal(await t.run("!!document.querySelector('#smsCode,#newpass')"),false);
  await click(t, login);
  assert.match(await submit(t, { user, pass: '' }), /Informe/);
  console.log('OK telas internas bloqueadas, sem atalho global ou recuperação simulada');

  assert.match(await register(t, 'Ana!', pass), /minúsculas/);
  for (const weak of ['Mar7Lua', 'a'.repeat(20), '12345678901234567890', 'password123456789', 'x'.repeat(129)]) {
    assert.match(await submit(t, { user, newpass: weak, confirm: weak }), /requisitos/);
  }
  assert.match(await submit(t, { user, newpass: pass, confirm: next }), /coincidem/);
  assert.equal(await submit(t, { user, newpass: pass, confirm: pass }), '');
  assert.match(await t.run("document.querySelector('h2').textContent"), /Conta criada/);
  await click(t, login);
  await loggedOut(t);
  assert.match(await register(t, user, pass), /em uso/);
  await click(t, login);
  assert.equal(await register(t, 'bia', pass), '');
  await click(t, login);
  const entries = await inspect(t);
  assert.equal(entries.length, 2);
  const original = entries.find(e => e.username === user);
  assert.deepEqual(Object.keys(original).sort(), ['algorithm','hash','id','revision','salt','username','wallet']);
  assert.notEqual(entries[0].wallet.address, entries[1].wallet.address);
  assert.match(original.wallet.address, /^0x[0-9A-Fa-f]{40}$/);
  assert.match(original.id, /^\d{12}$/);
  assert.notDeepEqual(entries[0].salt, entries[1].salt);
  assert.notDeepEqual(entries[0].hash, entries[1].hash);
  assert.equal(original.salt.length, 16);
  assert.deepEqual(original.hash, [...argon2Sync('argon2id', {
    message: pass.normalize('NFC'), nonce: Buffer.from(original.salt),
    memory: 65536, passes: 3, parallelism: 1, tagLength: 32
  })]);
  console.log('OK nomes únicos, regras de senha e Argon2id do navegador conferido com o Node');

  assert.equal(await submit(t, { user: 'ines', pass }), invalid);
  assert.equal(await submit(t, { user, pass: next }), invalid);
  await loggedOut(t);
  await signIn(t, ' ANA ', pass.normalize('NFD'));
  assert.equal(await t.run("document.querySelector('.wallet') !== null"), true);
  assert.equal(await t.run("JSON.stringify([localStorage,sessionStorage])"), '[{},{}]');
  await reload(t);
  await loggedOut(t);
  await signIn(t, user, pass);
  const second = await chrome.tab(server.url, t.browserContextId);
  await loggedOut(second);
  await signIn(second, user, pass);
  await goToAccount(t);
  assert.equal(await t.run("document.querySelector('.account-id strong').textContent"), (await t.state()).id);
  const rename = (accountUser, renamePassword) => submit(t, { accountUser, renamePassword }, '[data-submit=saveAccountUser]');
  assert.equal(await rename('luana', next), invalid);
  assert.match(await rename('bia', pass), /em uso/);
  assert.equal(await rename('luana', pass), '');
  await loggedOut(second);
  assert.equal(await submit(second, { user, pass }), invalid);
  await signIn(second, 'luana', pass);
  console.log('OK recarga, autenticação por aba, nome alterado só com a senha atual e ID estável');

  await click(t, '[data-action=accountPassword]');
  const change = (accountCurrent, accountNew) => submit(t, {
    accountCurrent, accountNew, accountConfirm: accountNew
  }, '[data-submit=saveAccountPassword]');
  assert.match(await change(pass, 'Mar7Lua'), /requisitos/);
  assert.equal(await change('errada', next), invalid);
  assert.match(await change(pass, pass), /diferente/);
  assert.equal(await change(pass, next), '');
  await loggedOut(second);
  await click(t, account);
  const updated = (await inspect(t)).find(e => e.id === original.id);
  assert.equal(updated.username, 'luana');
  assert.equal(updated.wallet.address, original.wallet.address);
  assert.notDeepEqual(updated.wallet.ciphertext, original.wallet.ciphertext);
  assert.notDeepEqual(updated.wallet.salt, original.wallet.salt);
  assert.notDeepEqual(updated.wallet.iv, original.wallet.iv);
  assert.notDeepEqual(updated.salt, original.salt);
  assert.notDeepEqual(updated.hash, original.hash);
  assert.equal(await submit(second, { user: 'luana', pass }), invalid);
  await signIn(second, 'luana', next);
  await logOut(t);
  await loggedOut(second);
  console.log('OK troca de senha, revogação em outra aba e saída explícita');

  const credentials = { user: 'luana', pass: next };
  for (let i = 0; i < 4; i++) assert.equal(await submit(t, { ...credentials, pass: 'falha' }), invalid);
  assert.match(await submit(second, { ...credentials, pass: 'falha' }), /Muitas tentativas/);
  await reload(t);
  assert.match(await submit(t, credentials), /Muitas tentativas/);
  await loggedOut(t);
  // Avança somente o relógio do documento de teste.
  await t.run('window.clock = Date.now; Date.now = () => clock() + 31000');
  await signIn(t, 'luana', next);
  await t.run("Date.now = () => clock() + 632000; document.getElementById('theme').click()");
  await loggedOut(t);
  assert.match(await t.run("document.getElementById('error').textContent"), /Sessão encerrada/);
  console.log('OK bloqueio progressivo entre abas e recargas, expiração por inatividade com relógio simulado');

  await t.run('Date.now = clock');
  const attempts = await Promise.all([t, second].map(tab => register(tab, 'alice', next)));
  assert.equal(attempts.filter(e => e === '').length, 1);
  assert.match(attempts.find(Boolean), /em uso/);
  assert.equal((await inspect(t)).filter(e => e.username === 'alice').length, 1);
  await click(t, login);
  await click(second, login);
  await signIn(t, 'alice', next);
  await signIn(second, 'bia', pass);
  await logOut(t);
  await waitFor(second, '#dock');
  console.log('OK cadastro simultâneo e saída sem afetar outra conta');

  for (const action of [
    'navigate|Extrato', 'navigate|Transferências', 'selectMethod|Zypay',
    'transferOptions', 'codePage', 'selectTab|Receber', 'receivePage|PIX',
    'navigate|Mercado'
  ]) await click(second, `[data-action="${action}"]`);
  await waitFor(second, '#marketLocked');
  assert.equal(await second.run("!!document.querySelector('#marketContent')"),false);
  await click(second,'[data-action="navigate|Notificações"]');
  await click(second, '#theme');
  await click(second, '[data-action="navigate|Configurações"]');
  for (const id of [1,2,3,4,0]) await click(second, '#settings-tab-' + id);
  await waitFor(second, '#backupFile');
  await logOut(second);
  await second.cmd('Page.navigate', { url: 'about:blank' });
  await until(() => second.run("location.href === 'about:blank'").catch(() => false), 'saída do site');
  await second.run('history.back()');
  await until(() => second.run("!!document.getElementById('pass')").catch(() => false), 'retorno ao site');
  await loggedOut(second);
  console.log('OK navegação autenticada, configurações e retorno pelo histórico');

  const unavailable = await chrome.tab(server.url, undefined,
    "Object.defineProperty(window, 'indexedDB', { value: undefined })");
  await loggedOut(unavailable);
  assert.match(await submit(unavailable, { user, pass }), /IndexedDB/);
  await loggedOut(unavailable);
  assert.match(await register(unavailable, user, pass), /IndexedDB/);
  assert.equal(await unavailable.run("!!document.getElementById('dock')"), false);
  console.log('OK armazenamento indisponível impede login e cadastro');
  assert.deepEqual(chrome.errors, []);
} finally {
  server.close();
  await chrome.close();
}
