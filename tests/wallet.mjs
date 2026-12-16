import assert from 'node:assert/strict';
import { argon2Sync, createDecipheriv, createECDH, hash, randomBytes } from 'node:crypto';
import { browser, php, until } from './chrome.mjs';
import { click, register, signIn, submit, waitFor } from './ui.mjs';
import { addressOf } from '../auth/wallet.js';

const user = 'carteira', pass = 'Café com maçãs e 3 viagens.', next = 'Nova frase com mais de 8 caracteres!';
const argon = (message, nonce) => argon2Sync('argon2id', {
  message: message.normalize('NFC'), nonce, memory: 65536, passes: 3, parallelism: 1, tagLength: 32
});

// Implementação independente, em OpenSSL. Não imprimir segredos nem em falhas.
function checkWallet(entry, password, expected) {
  const { wallet: w } = entry;
  assert.deepEqual(Object.keys(w).sort(), ['address','chainId','ciphertext','iv','salt','version']);
  assert.equal(w.chainId, 42220);
  assert.equal(w.version, 1);
  assert.equal(w.salt.length, 16);
  assert.equal(w.iv.length, 12);
  assert.equal(w.ciphertext.length, 48);
  assert.notDeepEqual(w.salt, entry.salt);
  function open(key) {
    const data = Buffer.from(w.ciphertext);
    const decrypt = createDecipheriv('aes-256-gcm', key, Buffer.from(w.iv));
    decrypt.setAAD(Buffer.from(`Zypay2/wallet/1/42220/${entry.id}/${w.address}`));
    decrypt.setAuthTag(data.subarray(-16));
    return Buffer.concat([decrypt.update(data.subarray(0, -16)), decrypt.final()]);
  }
  assert.throws(() => open(Buffer.from(entry.hash)));
  const key = argon(password, Buffer.concat([Buffer.from('Zypay2/wallet/v1/'), Buffer.from(w.salt)]));
  const secret = open(key);
  try {
    const ec = createECDH('secp256k1');
    ec.setPrivateKey(secret);
    const hex = hash('keccak-256', ec.getPublicKey().subarray(1)).slice(-40);
    const mask = hash('keccak-256', hex);
    const address = '0x' + hex.replace(/[a-f]/g, (c,i) => parseInt(mask[i],16) > 7 ? c.toUpperCase() : c);
    assert.equal(w.address, address);
    const fingerprint = hash('sha256', '0x' + secret.toString('hex'));
    if (expected) assert.ok(fingerprint === expected);
    return fingerprint;
  } finally {
    key.fill(0);
    secret.fill(0);
  }
}

const dbName = 'Zypay2-Accounts:/';
const database = (t, code) => t.run(`(async () => {
  const request = req => new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
  const db = await request(indexedDB.open('${dbName}'));
  const tx = db.transaction('accounts','readwrite');
  const done = new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onabort = () => rej(tx.error);
  });
  const store = tx.objectStore('accounts');
  const [entry] = await request(store.getAll());
  ${code}
  await done;
  db.close();
  return entry ? JSON.parse(JSON.stringify(entry, (_, val) => val instanceof Uint8Array ? [...val] : val)) : null;
})()`);
async function panel(t) {
  await until(() => t.run("!document.querySelector('#drawer')"), 'menu fechado');
  await click(t, '#theme');
  await click(t, '[data-action="navigate|Configurações"]');
  await click(t, '#settings-tab-1');
}
const protectedForm = async (t, walletPassword) => submit(t, await t.run('!!document.getElementById("exportCheck")')?
  {walletPassword,exportCheck:await t.run('walletAddress.value.slice(-6)')}:{walletPassword}, '#walletForm');
const hidden = t => t.run("document.getElementById('walletSecret').value === '' && document.getElementById('walletCopy').disabled");
const fingerprint = t => t.run(`(async () => {
  const input = document.getElementById('walletSecret');
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.value));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2,'0')).join('');
})()`);

const chrome = await browser(), web = await php();
try {
  const one = new Uint8Array(32);
  one[31] = 1;
  assert.equal(addressOf(one), '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf');
  const t = await chrome.tab(web.url);
  await waitFor(t, '#pass');
  // Falha da cifra durante o cadastro. Apenas neste perfil de teste.
  await t.run(`window.encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    crypto.subtle.encrypt = (alg, ...args) => new TextDecoder().decode(alg.additionalData).startsWith('Zypay2/wallet/')
      ? Promise.reject(Error('falha simulada')) : window.encrypt(alg, ...args); void 0`);
  assert.match(await register(t, user, pass), /cifrar a chave/);
  assert.equal(await database(t, ''), null);
  await t.run('delete crypto.subtle.encrypt');
  assert.equal(await submit(t, { user, newpass: pass, confirm: pass }), '');
  const original = await database(t, '');
  const digest = checkWallet(original, pass);
  console.log('OK falha de cifragem sem cadastro parcial, AES-GCM, secp256k1, Keccak e EIP-55 independentes');

  await click(t, '[data-show=login]');
  await signIn(t, user, pass);
  await panel(t);
  assert.equal(await t.run("document.getElementById('walletAddress').value"), original.wallet.address);
  assert.ok(await hidden(t));
  await click(t, '#walletEye');
  assert.match(await protectedForm(t, 'incorreta'), /incorretos/);
  assert.ok(await hidden(t));
  assert.equal(await protectedForm(t, pass.normalize('NFD')), '');
  assert.ok((await fingerprint(t)) === digest);
  await click(t, '#walletCopy');
  await click(t, 'dialog [value=no]');
  await click(t, '#walletEye');
  assert.ok(await hidden(t));
  await click(t, '#walletEye');
  assert.equal(await protectedForm(t, pass), '');
  assert.ok((await fingerprint(t)) === digest);
  const second = await chrome.tab('about:blank', t.browserContextId);
  await second.cmd('Page.bringToFront');
  await until(() => hidden(t), 'limpar ao ocultar a aba');
  await second.close();
  await t.cmd('Page.bringToFront');
  await click(t, '#walletEye');
  assert.equal(await protectedForm(t, pass), '');
  assert.ok((await fingerprint(t)) === digest);
  await t.run('window.oldField = document.getElementById("walletSecret"); void 0');
  await click(t, '#settings-tab-0');
  assert.ok(await t.run("oldField.value === '' && !oldField.isConnected"));
  console.log('OK senha obrigatória, exibição sob demanda e limpeza ao ocultar ou sair do painel');

  await click(t, '#theme');
  await click(t, '[data-action="navigate|Conta"]');
  await click(t, '[data-action=accountPassword]');
  const change = () => submit(t, {accountCurrent:pass,accountNew:next,accountConfirm:next}, '[data-submit=saveAccountPassword]');
  await database(t, 'entry.wallet.ciphertext[0] ^= 1; store.put(entry);');
  assert.match(await change(), /verificar a carteira/);
  const restored = await database(t, 'entry.wallet.ciphertext[0] ^= 1; store.put(entry);');
  assert.deepEqual(restored, original);
  assert.equal(await change(), '');
  const after = await database(t, '');
  assert.equal(after.wallet.address, original.wallet.address);
  checkWallet(after, next, digest);
  assert.throws(() => checkWallet(after, pass));
  console.log('OK corrupção detectada sem sobrescrever dados, mesma chave após a troca de senha');
  await panel(t);
  await click(t, '#walletEye');
  assert.equal(await protectedForm(t, next), '');
  assert.ok((await fingerprint(t)) === digest);
  const started = Date.now();
  await until(() => hidden(t), 'ocultar automaticamente a chave', 38000);
  assert.ok(Date.now() - started > 28000);
  console.log('OK ocultação automática após 30 segundos reais');

  await database(t, 'entry.wallet.address = "0x" + "a".repeat(40); store.put(entry);');
  await t.cmd('Page.reload');
  await until(() => t.run("!!document.querySelector('#pass')").catch(() => false), 'recarga');
  assert.match(await submit(t, {user, pass:next}), /verificar a carteira/);
  assert.ok(await t.run("!document.getElementById('dock')"));
  console.log('OK endereço público adulterado rejeitado');

  const legacy = await chrome.tab(web.url);
  await waitFor(legacy, '#pass');
  const salt = randomBytes(16);
  const entry = {id:'000000000001', revision:crypto.randomUUID(), username:user, algorithm:original.algorithm,
    hash:[...argon(pass, salt)], salt:[...salt]};
  await legacy.run(`new Promise((resolve,reject) => {
    const req = indexedDB.open('${dbName}',1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore('accounts',{keyPath:'id'});
      store.createIndex('username','username',{unique:true});
      req.result.createObjectStore('limits');
      const entry = ${JSON.stringify(entry)};
      entry.salt = new Uint8Array(entry.salt);
      entry.hash = new Uint8Array(entry.hash);
      store.add(entry);
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {req.result.close(); resolve(true)};
  })`);
  await signIn(legacy, user, pass);
  await panel(legacy);
  assert.equal((await database(legacy, '')).wallet, null);
  assert.match(await protectedForm(legacy, 'errada'), /incorretos/);
  assert.equal(await protectedForm(legacy, pass), '');
  const migrated = await database(legacy, '');
  assert.equal(migrated.id, entry.id);
  checkWallet(migrated, pass);
  assert.equal(await legacy.run("document.getElementById('walletAddress').value"), migrated.wallet.address);
  assert.ok(await hidden(legacy));
  console.log('OK migração de conta antiga com criação explícita e preservação do ID');
  assert.deepEqual(chrome.errors, []);
} finally {
  web.close();
  await chrome.close();
}
