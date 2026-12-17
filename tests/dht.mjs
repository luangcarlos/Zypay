// Fase 2 do plano de escala: simulação da DHT Kademlia usando o código real de busca (p2p/dht.js).
// Metas: achar qualquer nó entre 100 mil em até 8 rodadas (99% das buscas) e, com 20% de nós
// maliciosos e IDs escolhidos perto da vítima, manter um caminho honesto em 99% dos casos.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Table, lookup, bucketOf, closest, K, MAX_PER_VIA } from '../p2p/dht.js';

// Tabela real: limites por bootstrap, preferência pelos antigos e reservas.
{
  const hex = () => randomBytes(32).toString('hex');
  const self = hex(), t = new Table(self);
  const near = id => self.slice(0, 2) + id.slice(2); // mesmo primeiro byte: baldes 8+
  assert.equal(t.add({ id: self, via: 'a' }), 'rejected');
  let added = 0;
  for (let i = 0; i < 400; i++) if (t.add({ id: hex(), via: 'boot' + (i % 50) }) === 'added') added++;
  assert.ok(t.size === added && t.size <= 256 * K);
  for (const b of t.buckets.values()) {
    assert.ok(b.length <= K);
    const per = {}; for (const e of b) per[e.via] = (per[e.via] || 0) + 1;
    assert.ok(Object.values(per).every(n => n <= MAX_PER_VIA));
  }
  // Um atacante com um único bootstrap ocupa no máximo 2 vagas por balde.
  const one = new Table(self);
  for (let i = 0; i < 100; i++) one.add({ id: near(hex()), via: 'evil' });
  for (const b of one.buckets.values()) assert.ok(b.length <= MAX_PER_VIA);
  // Balde cheio mantém os antigos; o novo vira reserva e entra após 3 falhas de um antigo.
  const full = new Table(self, { k: 2, perVia: 2 });
  const flip = self[0] === '0' ? '8' : '0';
  const a = flip + hex().slice(1), b = flip + hex().slice(1), c = flip + hex().slice(1);
  assert.equal(full.add({ id: a, via: 'x' }), 'added');
  assert.equal(full.add({ id: b, via: 'y' }), 'added');
  assert.equal(full.add({ id: c, via: 'z' }), 'full');
  assert.ok(!full.has(c));
  full.failed(a); full.failed(a);
  assert.ok(full.has(a));
  full.failed(a);
  assert.ok(!full.has(a) && full.has(c));
  console.log('OK tabela Kademlia: baldes de', K, ', até', MAX_PER_VIA, 'por bootstrap, antigos preferidos e reservas');
}

// Rede simulada. IDs como BigInt ordenados; a tabela de cada nó é montada sob demanda,
// sorteando até K contatos por balde dentro da faixa de prefixo correspondente.
function network(n, { bootstraps = 500, malicious = 0, near = null, nearCount = 0, seed = 1, first = null } = {}) {
  let s = seed >>> 0;
  const rand = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const ids = [];
  for (let i = 0; i < n; i++) ids.push(BigInt('0x' + randomBytes(32).toString('hex')));
  if (first) ids[0] = BigInt('0x' + first);
  // Sybil direcionado: IDs escolhidos perto da vítima (ignorando o custo da prova de trabalho).
  const nearBig = near ? BigInt('0x' + near) : null;
  for (let i = 0; i < nearCount; i++) ids[n - 1 - i] = nearBig ^ BigInt(Math.floor(rand() * 2 ** 20) + 1);
  const order = ids.map((v, i) => [v, i]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const sorted = order.map(([v]) => v), index = order.map(([, i]) => i);
  const hexOf = v => v.toString(16).padStart(64, '0');
  const evil = new Uint8Array(n);
  for (let i = n - nearCount; i < n; i++) evil[i] = 1;
  let marked = nearCount;
  while (marked < Math.floor(n * malicious)) { const i = Math.floor(rand() * n); if (!evil[i]) { evil[i] = 1; marked++; } }
  // Maliciosos usam poucos bootstraps próprios; honestos se espalham pelos demais.
  const via = i => evil[i] ? 'evil' + (i % 4) : 'boot' + (i % bootstraps);
  const contact = i => ({ id: hexOf(ids[i]), via: via(i), i });
  const lower = v => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] < v) lo = m + 1; else hi = m; } return lo; };
  const tables = new Map();
  function table(i) {
    if (tables.has(i)) return tables.get(i);
    const self = contact(i), t = new Table(self.id);
    for (let b = 0; b < 256; b++) {
      const shift = BigInt(255 - b);
      const base = ((ids[i] >> shift) ^ 1n) << shift;
      const lo = lower(base), hi = lower(base + (1n << shift));
      if (hi <= lo) { if (b > 40) break; continue; }
      const count = hi - lo, picks = Math.min(count, K * 3);
      for (let p = 0; p < picks && (t.buckets.get(b)?.length || 0) < K; p++) {
        const j = index[count <= K * 3 ? lo + p : lo + Math.floor(rand() * count)];
        t.add(contact(j));
      }
    }
    tables.set(i, t);
    if (tables.size > 4000) tables.delete(tables.keys().next().value);
    return t;
  }
  const evilList = [];
  for (let i = 0; i < n; i++) if (evil[i]) evilList.push(contact(i));
  // Atacante forte: responde só com outros maliciosos mais próximos do alvo e esconde o alvo.
  const offline = new Uint8Array(n);
  const query = async (c, target) => offline[c.i] ? Promise.reject(Error('saiu da rede')) : evil[c.i] ? closest(target, evilList.filter(e => e.id !== target), K)
    : table(c.i).closest(target, K);
  return { n, contact, table, query, evil, hexOf, ids, offline };
}

async function measure(net, lookups, pick, options) {
  const rounds = [];
  let ok = 0, honestPath = 0;
  for (let q = 0; q < lookups; q++) {
    const [from, to] = pick();
    const target = net.contact(to).id;
    const r = await lookup(target, net.table(from).all(), net.query, options);
    rounds.push(r.rounds);
    if (r.foundBy >= 1 || r.closest[0]?.id === target) { ok++; honestPath++; }
  }
  rounds.sort((a, b) => a - b);
  return { ok: ok / lookups, p99: rounds[Math.floor(rounds.length * 0.99) - 1], mean: rounds.reduce((a, b) => a + b, 0) / rounds.length };
}

const sizes = (process.env.ZYPAY_DHT_SIZES || '100000').split(',').map(Number);
for (const n of sizes) {
  const net = network(n);
  const pick = () => [Math.floor(Math.random() * n), Math.floor(Math.random() * n)];
  const t0 = Date.now();
  const r = await measure(net, Number(process.env.ZYPAY_DHT_LOOKUPS || 400), pick);
  console.log(`${n} nós: ${(r.ok * 100).toFixed(1)}% encontrados, rodadas média ${r.mean.toFixed(2)}, p99 ${r.p99} (${Date.now() - t0} ms)`);
  assert.ok(r.ok >= 0.99, 'buscas concluídas');
  assert.ok(r.p99 <= 8, 'até 8 rodadas');
  // Entrada e saída contínuas: 20% dos contatos das tabelas saíram sem avisar.
  for (let i = 0; i < n; i++) if (Math.random() < 0.2) net.offline[i] = 1;
  const online = []; for (let i = 0; i < n; i++) if (!net.offline[i]) online.push(i);
  const pickOnline = () => [online[Math.floor(Math.random() * online.length)], online[Math.floor(Math.random() * online.length)]];
  const churn = await measure(net, 200, pickOnline);
  console.log(`  com 20% saindo sem avisar: ${(churn.ok * 100).toFixed(1)}% encontrados, p99 ${churn.p99} rodadas`);
  assert.ok(churn.ok >= 0.99 && churn.p99 <= 8);
}

// Eclipse: 20% maliciosos, 64 deles com IDs grudados na vítima, todos mentindo nas respostas.
{
  const n = Number(process.env.ZYPAY_ECLIPSE_NODES || 20000);
  const victimIndex = 0;
  const victim = randomBytes(32).toString('hex');
  // A vítima é o índice 0; os IDs próximos dela ocupam o fim da lista e são todos maliciosos.
  const net = network(n, { malicious: 0.2, near: victim, nearCount: 64, seed: 7, first: victim });
  assert.equal(net.evil[victimIndex], 0);
  const honest = []; for (let i = 1; i < n; i++) if (!net.evil[i]) honest.push(i);
  const r = await measure(net, Number(process.env.ZYPAY_ECLIPSE_LOOKUPS || 300),
    () => [honest[Math.floor(Math.random() * honest.length)], victimIndex]);
  console.log(`Eclipse com 20% maliciosos: vítima encontrada por caminho honesto em ${(r.ok * 100).toFixed(1)}% das buscas`);
  const single = await measure(net, 200, () => [honest[Math.floor(Math.random() * honest.length)], victimIndex], { paths: 1 });
  console.log(`  sem caminhos disjuntos (1 caminho): ${(single.ok * 100).toFixed(1)}%`);
  // Limite por bootstrap: a vítima mantém contatos honestos nos baldes próximos.
  const t = net.table(victimIndex);
  const closeHonest = t.closest(victim, K).filter(e => !net.evil[e.i]).length;
  console.log('contatos honestos entre os', K, 'mais próximos da vítima:', closeHonest);
  assert.ok(closeHonest >= K / 2);
  assert.ok(r.ok >= 0.99, 'caminho honesto em 99% dos casos');
}
console.log('OK DHT: busca em até 8 rodadas e resistência a Eclipse dentro das metas do plano');
