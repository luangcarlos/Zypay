// Fase 3 do plano de escala: malha entre bootstraps formada pelos relatos dos clientes.
// Um endereço só é divulgado depois de relatado a partir de ZYPAY_BOOT_QUORUM faixas de rede
// (padrão 3). Todos os testes vêm de 127.0.0.1, então o quórum 3 nunca é atingido aqui.
import assert from 'node:assert/strict';
import { advertise, newIdentity, signedRequest } from '../p2p/protocol.js';
import { php } from './chrome.mjs';

const strict = await php(), open = await php(0, { ZYPAY_BOOT_QUORUM: '1' });
try {
  const session = crypto.randomUUID();
  const call = async (identity, url, fields, status = 200) => {
    const card = await advertise(identity, url);
    const { body } = await signedRequest(identity, url, { session, card, acks: [], ...fields });
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(r.status, status, await r.clone().text());
    return r.json();
  };
  const other = 'https://outro.example.org/p2p/bootstrap.php';
  for (const server of [strict, open]) {
    const url = server.url + 'p2p/bootstrap.php';
    const a = await newIdentity(), b = await newIdentity();
    // Relatos inválidos: lista longa, endereço que não é bootstrap, o próprio servidor.
    await call(a, url, { action: 'sync', boots: [other, other, other, other, other] }, 400);
    const first = await call(a, url, { action: 'sync', boots: [other, 'https://x.example.org/outra.php', url], wantBoots: true });
    const later = await call(b, url, { action: 'sync', wantBoots: true });
    const sem = await call(b, url, { action: 'sync' });
    assert.equal(sem.federation, undefined);
    if (server === strict) {
      assert.deepEqual(later.federation, []);
    } else {
      assert.deepEqual(later.federation, [other]);
      assert.ok(Array.isArray(first.federation));
    }
  }
  console.log('OK malha entre bootstraps: relatos validados, quórum por faixa de rede e lista só quando pedida');
} finally { strict.close(); open.close(); }
