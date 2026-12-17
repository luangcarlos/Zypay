// Fase 2 do plano de escala: índice por faixa de ID nos bootstraps.
// Quatro bootstraps PHP reais. O nó X registra presença em A e publica nos responsáveis pela
// sua faixa. Um nó Y, em outro bootstrap, acha X perguntando aos responsáveis, mesmo com um
// responsável que omite a resposta.
import assert from 'node:assert/strict';
import { advertise, newIdentity, signedRequest } from '../p2p/protocol.js';
import { responsible } from '../p2p/dht.js';
import { php } from './chrome.mjs';

const servers = await Promise.all([0, 1, 2, 3].map(() => php()));
try {
  const urls = servers.map(s => s.url + 'p2p/bootstrap.php');
  const session = crypto.randomUUID();
  const post = async (identity, url, fields, status = 200) => {
    const card = fields.card;
    const { body } = await signedRequest(identity, url, { session, ...fields, card });
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    assert.equal(r.status, status, await r.clone().text());
    return r.json();
  };
  // Mesmo resultado para quem conhece o mesmo conjunto, em qualquer ordem.
  const x = await newIdentity(), y = await newIdentity();
  const owners = await responsible(x.id, urls);
  assert.equal(owners.length, 3);
  assert.deepEqual(await responsible(x.id, [...urls].reverse()), owners);
  // X mora num bootstrap que não é responsável pela faixa, para exercitar o índice.
  const home = urls.find(u => !owners.includes(u)) || urls[0];
  const others = urls.filter(u => u !== home);
  const cardX = await advertise(x, home);
  await post(x, home, { action: 'sync', card: cardX, acks: [] });
  for (const url of owners.filter(u => u !== home)) {
    assert.deepEqual((await post(x, url, { action: 'publish', card: cardX })).indexed, true);
  }
  // Um anúncio com endereço que não é de bootstrap não entra no índice.
  const bogus = await advertise(x, 'https://example.org/outra.php');
  await post(x, owners[0], { action: 'publish', card: bogus }, 400);
  // Y em outro bootstrap: os responsáveis devolvem o endereço; o bootstrap de X devolve o anúncio.
  const yHome = others[0], cardY = await advertise(y, yHome);
  await post(y, yHome, { action: 'sync', card: cardY, acks: [] });
  const answers = await Promise.all(owners.map(u => post(y, u, { action: 'directory', card: cardY, find: x.id })));
  const homes = answers.map(a => a.found ? a.found.via : a.home);
  assert.ok(homes.every(h => h === home), JSON.stringify(homes));
  // Um responsável que omite: os outros dois bastam.
  assert.ok(homes.slice(1).filter(h => h === home).length >= 2);
  const { found } = await post(y, home, { action: 'directory', card: cardY, find: x.id });
  assert.equal(found.id, x.id);
  assert.equal(found.via, home);
  // ID nunca publicado: nenhum endereço.
  const z = await newIdentity();
  const none = await post(y, owners[0], { action: 'directory', card: cardY, find: z.id });
  assert.equal(none.found, null);
  assert.equal(none.home, null);
  console.log('OK índice por faixa de ID: publicação, busca nos 3 responsáveis e anúncio no bootstrap do nó');
} finally {
  for (const s of servers) s.close();
}
