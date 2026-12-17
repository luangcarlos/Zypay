import assert from 'node:assert/strict';
import { php } from './chrome.mjs';
import { advertise, newIdentity, signedRequest, verifyCard } from '../p2p/protocol.js';
import { Quality } from '../p2p/quality.js';

const server = await php(0, { ZYPAY_IP_BURST: '2' });
try {
  globalThis.location = new URL(server.url);
  const { Bootstrap, trustedEndpoint } = await import('../p2p/bootstrap.js');
  const url = server.url + 'p2p/bootstrap.php';
  // A origem do módulo no Node é file:, por isso a origem de teste é autorizada explicitamente.
  assert.equal(trustedEndpoint('https://untrusted.example/p2p/bootstrap.php'), false);
  assert.equal(trustedEndpoint('https://user:pass@untrusted.example/p2p/bootstrap.php'), false);
  const boot = new Bootstrap({ store: { manual: [url] }, validated() {} });
  let calls = 0;
  const fetchJSON = boot.fetchJSON.bind(boot);
  boot.fetchJSON = async () => { calls++; return { service: 'zypay2-p2p-v2', endpoint: url, probe: 'incorreto' }; };
  await assert.rejects(boot.probe('https://untrusted.example/p2p/bootstrap.php'), /não autorizada/);
  assert.equal(calls, 0);
  await assert.rejects(boot.probe(url), /inválido/);
  assert.equal(boot.checked.size, 0);
  boot.fetchJSON = fetchJSON;
  await boot.probe(url);
  assert.ok(boot.checked.has(url));
  const probe = () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ probe: crypto.randomUUID() }) });
  assert.equal((await probe()).status, 200);
  assert.equal((await probe()).status, 429);
  console.log('OK endereço não autorizado sem tráfego, desafio incorreto rejeitado, limite por IP');
} finally { server.close(); }

const test = await php();
try {
  const identity = await newIdentity();
  const url = test.url + 'p2p/bootstrap.php';
  let bad = await advertise({ ...identity, work: identity.work + 1 }, url);
  while (await verifyCard(bad)) bad = await advertise({ ...identity, work: bad.work + 1 }, url);
  const send = async (card, signer = identity) => {
    const { body } = await signedRequest(signer, url, { action: 'directory', session: crypto.randomUUID(), card });
    return (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status;
  };
  assert.equal(await send(bad), 401);
  const valid = await advertise(identity, url);
  assert.equal(await send(valid), 200);
  // A cota é de 48 a cada 10 s. Uma rajada de 55 pode ser totalmente
  // reposta em 1,7 s no servidor PHP serial. Mantemos a carga abaixo da
  // cota de origem de 120 para testar apenas o limite por identidade.
  const statuses = await Promise.all(Array.from({ length: 96 }, () => send(valid)));
  assert.ok(statuses.every(status=>status===200 || status===429));
  assert.ok(statuses.includes(429));
  const other = await newIdentity();
  assert.equal(await send(await advertise(other, url), other), 200);
  console.log('OK prova inválida mesmo com assinatura válida, limite por ID isolado');
} finally { test.close(); }

const q = new Quality();
q.sample('rápido', 25);
q.sample('lento', 320);
assert.deepEqual(q.rank(['lento', 'rápido']), ['rápido', 'lento']);
for (let i = 0; i < 5; i++) q.failure('rápido');
assert.equal(q.rank(['rápido', 'lento'])[0], 'lento');
q.violation('rápido');
assert.deepEqual(q.rank(['rápido', 'lento']), ['lento']);
const restored = new Quality([...q.rows]);
assert.equal(restored.blocked('rápido'), true);
console.log('OK seleção por RTT, falhas, isolamento e restauração de reputação');
