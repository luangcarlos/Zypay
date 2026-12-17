// Defesas contra Sybil, Eclipse, roteamento, DoS/DDoS, whitewashing e maioria artificial (51%).
// Parte lógica em Node com a classe Network real e parte no PHP real em loopback.
import assert from 'node:assert/strict';
import { php } from './chrome.mjs';

globalThis.location = new URL('http://127.0.0.1:1/');
const { Bucket, remember, Ages, diversify, chooseAnchors, siteOf, YOUNG_MS } = await import('../p2p/defense.js');
const { Quality } = await import('../p2p/quality.js');
const { Network } = await import('../p2p/network.js');
const { advertise, newIdentity, signedRequest } = await import('../p2p/protocol.js');
const { primary } = await import('../p2p/config.js');
const { selectWitnesses } = await import('../payments/witnesses.js');

// Reservas e mapas limitados.
{
  const b = new Bucket(3, 1, 0);
  assert.deepEqual([b.take(1, 0), b.take(1, 0), b.take(1, 0), b.take(1, 0)], [true, true, true, false]);
  assert.equal(b.take(1, 1000), true);
  const m = new Map();
  for (let i = 0; i < 10; i++) remember(m, 'k' + i, Date.now() + 60000, 4);
  assert.equal(m.size, 4);
  assert.deepEqual([...m.keys()], ['k6', 'k7', 'k8', 'k9']);
  assert.equal(remember(m, 'k9', 0, 4), false);
  console.log('OK cotas contínuas e tabelas que descartam os mais antigos em vez de travar');
}

// Idade local, diversidade de vizinhos e âncoras.
{
  const now = Date.now();
  const ages = new Ages();
  const q = new Quality();
  const old = ['o1', 'o2', 'o3'], young = ['y1', 'y2', 'y3', 'y4'];
  for (const id of old) ages.seen(id, now - 2 * YOUNG_MS);
  for (const id of young) ages.seen(id, now - 1000);
  // Anel tomado por identidades recém-criadas (ataque Eclipse com IDs escolhidos).
  const plan = { preferred: new Set([...young, 'o1']), reserve: new Set(['o2', 'o3']) };
  diversify(plan, { ages, quality: q, now });
  assert.equal([...plan.preferred].filter(id => ages.young(id, now)).length, 2);
  assert.ok(plan.preferred.has('o2') && plan.preferred.has('o3'));
  assert.equal(plan.preferred.size, 5);
  // Rede nova: todos jovens, nada muda.
  const fresh = { preferred: new Set(young), reserve: new Set() };
  diversify(fresh, { ages, quality: q, now });
  assert.deepEqual([...fresh.preferred], young);
  // Ponte ou contraparte escolhida pelo usuário nunca é rebaixada.
  const pinned = { preferred: new Set(young), reserve: new Set(old) };
  diversify(pinned, { ages, quality: q, now, pinned: new Set(['y1', 'y2', 'y3']) });
  assert.ok(['y1', 'y2', 'y3'].every(id => pinned.preferred.has(id)));
  // Âncora antiga volta ao conjunto preferido.
  const anchored = { preferred: new Set(['a', 'b', 'c', 'd', 'e']), reserve: new Set(['o1']) };
  for (const id of 'abcde') ages.seen(id, now - 2 * YOUNG_MS);
  diversify(anchored, { ages, quality: q, now, anchors: ['o1'], active: new Set(['o1']) });
  assert.ok(anchored.preferred.has('o1') && anchored.preferred.size === 5);
  const links = new Map([['o1', { id: 'o1', ready: true, openedAt: now - 3600000 }],
    ['y1', { id: 'y1', ready: true, openedAt: now - 3600000 }], ['o2', { id: 'o2', ready: true, openedAt: now - 1000 }]]);
  assert.deepEqual(chooseAnchors(links, { ages, quality: q, now }), ['o1']);
  const restored = new Ages(JSON.parse(JSON.stringify([...ages.rows])));
  assert.equal(restored.young('o1', now), false);
  console.log('OK no máximo duas identidades jovens entre os vizinhos, âncoras e redes novas preservadas');
}

// Isolamento progressivo de reincidentes (whitewashing de comportamento).
{
  const q = new Quality();
  q.violation('x');
  const first = q.rows.get('x').until - Date.now();
  q.rows.get('x').until = 0;
  q.violation('x');
  const second = q.rows.get('x').until - Date.now();
  assert.ok(first <= 60000 && second > 4 * 60000);
  console.log('OK isolamento de 1 minuto cresce para 5 minutos na reincidência');
}

// Testemunhas: menos peso para jovens e para o mesmo bootstrap (51%).
{
  let together = 0, young = 0;
  const peers = { a: { via: 'x', age: 1e9 }, b: { via: 'x', age: 1e9 }, c: { via: 'y', age: 1e9 }, d: { via: 'z', age: 1e9 },
    e: { via: 'w', age: 0 } };
  for (let i = 0; i < 4000; i++) {
    const picked = selectWitnesses(['a', 'b', 'c', 'd', 'e'], null, Math.random, peers);
    if (picked.includes('a') && picked.includes('b')) together++;
    if (picked.includes('e')) young++;
  }
  // Sem a regra, a e b juntos apareceriam em 30% das rodadas e e em 60%.
  assert.ok(together / 4000 < 0.25, 'mesmo bootstrap ' + together);
  assert.ok(young / 4000 < 0.5, 'jovem ' + young);
  console.log('OK seleção de testemunhas diversifica bootstraps e reduz o peso de identidades novas');
}

assert.equal(siteOf('https://a.b.example.com/p2p/bootstrap.php'), 'example.com');
assert.equal(siteOf('https://x.zypay.com.br/p2p/bootstrap.php'), 'zypay.com.br');

// Classe Network real, sem WebRTC e com armazenamento em memória.
async function network(manual = []) {
  const identity = await newIdentity();
  const store = { identity, nodes: [], boots: [], logs: [], manual, outbox: [], receipts: [], recent: [], quality: [],
    put: async () => {}, close() {}, storedNode: async () => undefined, nodeCount: 0 };
  const n = new Network(store, () => {}, () => {});
  n.card = await advertise(identity, primary);
  return n;
}
const link = (id = 'f'.repeat(64)) => ({ id, current: () => true, violation() { this.bad = (this.bad || 0) + 1; },
  send() { this.sent = (this.sent || 0) + 1; return true; }, ready: true });

{
  const n = await network();
  const cards = [];
  for (let i = 0; i < 40; i++) cards.push(await advertise(await newIdentity(), primary));
  // Anúncios só recebidos de um vizinho não entram no anel enquanto o bootstrap está online.
  n.bootstrap.state = 'online';
  const peer = link();
  for (let i = 0; i < cards.length; i += 16) await n.receive(peer, { type: 'directory', cards: cards.slice(i, i + 16), boots: [] });
  assert.equal(n.cards.size, 40);
  assert.equal(n.activeIds().length, 0);
  assert.equal(n.attesting.size, 40);
  // O bootstrap declarado confirma a presença de um deles.
  await n.learn([cards[0]]);
  assert.deepEqual(n.activeIds(), [cards[0].id]);
  // Com o bootstrap fora do ar, a malha continua usando os anúncios recentes.
  n.bootstrap.state = 'offline';
  assert.equal(n.activeIds().length, 40);
  console.log('OK identidades injetadas por vizinhos só entram no anel após atestação do bootstrap');

  // Cota de verificação por vizinho contra inundação de anúncios (Sybil/DoS de CPU).
  const flood = link('e'.repeat(64));
  flood.budgets = { cards: new Bucket(10, 0.001) };
  const more = [];
  for (let i = 0; i < 16; i++) more.push(await advertise(await newIdentity(), primary));
  await n.receive(flood, { type: 'directory', cards: more, boots: [] });
  assert.equal(n.cards.size, 50);
  console.log('OK cota de verificações por vizinho limita a inundação de identidades');

  // Encaminhamento limitado por vizinho (ataque de roteamento e amplificação).
  const relay = link('d'.repeat(64));
  n.links.set('c'.repeat(64), link('c'.repeat(64)));
  let forwarded = 0;
  n.broadcast = () => { forwarded++; return 1; };
  for (let i = 0; i < 200; i++) {
    n.messages.forward({ from: cards[1].id, to: cards[2].id, at: Date.now(), iv: String(i).padStart(16, 'A'), data: 'x' }, relay, 4);
  }
  assert.ok(forwarded <= 50 && forwarded >= 40, 'encaminhados ' + forwarded);
  // A tabela de deduplicação cheia não interrompe o roteamento de outro vizinho.
  for (let i = 0; i < 5000; i++) n.messages.forwarded.set('x' + i, Date.now() + 60000);
  const other = link('b'.repeat(64));
  const before = forwarded;
  n.messages.forward({ from: cards[1].id, to: cards[2].id, at: Date.now(), iv: 'Z'.repeat(16), data: 'x' }, other, 4);
  assert.equal(forwarded, before + 1);
  console.log('OK cota de retransmissão por vizinho e deduplicação sem bloqueio por tabela cheia');
}

// Divulgação de novos bootstraps entre os nós.
{
  const n = await network();
  const peer = link();
  const urls = ['https://a.exemplo.com.br/p2p/bootstrap.php', 'https://b.exemplo.com.br/p2p/bootstrap.php',
    'https://c.exemplo.com.br/p2p/bootstrap.php', 'https://outro.org/p2p/bootstrap.php', 'https://mais.net/p2p/bootstrap.php'];
  await n.receive(peer, { type: 'directory', cards: [], boots: urls });
  // No máximo quatro endereços desconhecidos por minuto de cada vizinho.
  assert.equal(n.candidates.size, 4);
  assert.equal(n.boots.has(urls[0]), false);
  n.bootstrap.enabled = true;
  const probed = [];
  n.bootstrap.probe = async url => { probed.push(url); if (url.includes('outro')) throw Error('incompatível'); };
  n.broadcast = () => 0;
  for (let i = 0; i < 4; i++) {
    n.nextCandidate = 0;
    n.tryCandidate();
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.deepEqual(probed, urls.slice(0, 4));
  // Dois por domínio registrável. O incompatível fica bloqueado por uma hora.
  assert.deepEqual([...n.federated.keys()], urls.slice(0, 2));
  assert.ok(n.boots.has(urls[0]) && n.verified.has(urls[0]));
  assert.ok(n.banned.has(urls[3]));
  assert.deepEqual(n.state.federated, urls.slice(0, 2));
  // Sondagens espaçadas: só uma a cada 20 segundos.
  n.candidates.set(urls[4], { at: Date.now() });
  n.tryCandidate();
  assert.equal(probed.length, 4);
  // Falhas repetidas removem o endereço divulgado.
  for (let i = 0; i < 3; i++) n.bootFailed(urls[1]);
  assert.equal(n.boots.has(urls[1]), false);
  // Um bootstrap divulgado nunca é elegível para o Asaas: só a configuração do usuário.
  const { trustedEndpoint } = await import('../p2p/bootstrap.js');
  assert.equal(trustedEndpoint(urls[0], []), false);
  console.log('OK novos bootstraps divulgados, verificados por desafio, limitados por domínio e fora do Asaas');
}

// PHP real: faixa de rede, rotatividade, disco, carga e caixa por remetente.
async function sync(url, identity, status) {
  const card = await advertise(identity, url);
  const { body } = await signedRequest(identity, url, { action: 'sync', session: crypto.randomUUID(), card });
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  if (status) assert.equal(r.status, status);
  return r.status;
}
const ids = [];
for (let i = 0; i < 4; i++) ids.push(await newIdentity());
for (const [env, expect, label] of [
  [{ ZYPAY_JOIN_BURST: '100', ZYPAY_SUBNET_JOIN_BURST: '2' }, [200, 200, 429], 'faixa de rede /24'],
  [{ ZYPAY_JOIN_BURST: '100', ZYPAY_IDS_PER_HOUR: '2' }, [200, 200, 429], 'rotatividade de IDs por hora'],
  [{ ZYPAY_MIN_FREE_MB: '100000' }, [507], 'espaço mínimo em disco'],
]) {
  const server = await php(0, env);
  try {
    const url = server.url + 'p2p/bootstrap.php';
    const statuses = [];
    for (let i = 0; i < expect.length; i++) statuses.push(await sync(url, ids[i]));
    assert.deepEqual(statuses, expect, label);
    // A renovação de quem já está presente continua permitida.
    if (expect[0] === 200) await sync(url, ids[0], 200);
  } finally { server.close(); }
}
{
  const server = await php(0, { ZYPAY_MAX_LOAD: '0.000001' });
  try {
    const url = server.url + 'p2p/bootstrap.php';
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ probe: crypto.randomUUID() }) });
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('retry-after'), '15');
  } finally { server.close(); }
}
console.log('OK PHP limita novas identidades por faixa de rede e por hora, protege o disco e descarta carga');

// Prova de trabalho de 24 bits: provisória na criação, definitiva em segundo plano.
{
  const { strongWork, proofValid } = await import('../p2p/protocol.js');
  const { WORK_BITS } = await import('../p2p/work.js');
  assert.equal(WORK_BITS, 24);
  const n = await network();
  assert.equal(strongWork(n.id, n.identity.work), false);
  assert.equal(await proofValid(n.id, n.identity.work), true);
  assert.equal(n.risky(n.id), true);
  const saved = [];
  n.store.put = async (table, key, value) => { saved.push([table, key]); };
  const started = Date.now();
  await n.upgradeWork();
  assert.equal(strongWork(n.id, n.identity.work), true);
  assert.ok(saved.some(([t, k]) => t === 'local' && k === 'identity'));
  console.log('OK prova definitiva de 24 bits calculada em segundo plano em ' + (Date.now() - started) + ' ms (Node, 1 núcleo)');
  const strong = n.identity, weak = await newIdentity();
  for (const [env, expect] of [[{}, [200, 200]], [{ ZYPAY_STRONG_WORK: '1' }, [200, 401]]]) {
    const server = await php(0, env);
    try {
      const url = server.url + 'p2p/bootstrap.php';
      assert.deepEqual([await sync(url, strong), await sync(url, weak)], expect);
    } finally { server.close(); }
  }
  console.log('OK PHP aceita a prova provisória na transição e pode exigir só a de 24 bits');
}
