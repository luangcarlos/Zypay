// Fase 3 do plano de escala: divisão de carga entre bootstraps pela faixa de ID.
// Cada nó mora no candidato cujo SHA-256 do endereço é mais próximo do seu ID (p2p/dht.js).
// Meta: nenhum bootstrap acima de 2 vezes a média. Mede também o que acontece quando os nós
// só conhecem parte dos bootstraps e quando um sai do ar.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { responsible } from '../p2p/dht.js';

const N = Number(process.env.ZYPAY_BALANCE_NODES || 100000), B = Number(process.env.ZYPAY_BALANCE_BOOTS || 200);
const boots = Array.from({ length: B }, (_, i) => `https://b${i}.example.org/p2p/bootstrap.php`);
const ids = Array.from({ length: N }, () => randomBytes(32).toString('hex'));
async function load(known) {
  const counts = new Map(boots.map(b => [b, 0]));
  for (let i = 0; i < N; i++) { const [home] = await responsible(ids[i], known(i), 1); counts.set(home, counts.get(home) + 1); }
  const used = [...counts.values()].filter(v => v > 0), mean = N / used.length, max = Math.max(...used);
  return { ratio: max / mean, max, mean, counts };
}
const all = await load(() => boots);
console.log(`${N} nós em ${B} bootstraps, todos conhecidos: máximo ${(all.ratio).toFixed(2)}x a média`);
assert.ok(all.ratio <= 2, 'nenhum bootstrap acima de 2x a média');
// Conhecimento parcial: cada nó conhece 80% dos bootstraps (gossip ainda propagando).
const partial = await load(i => boots.filter((_, j) => (i * 31 + j * 17) % 10 < 8));
console.log(`conhecendo 80% dos bootstraps: máximo ${partial.ratio.toFixed(2)}x a média`);
assert.ok(partial.ratio <= 2);
// Um bootstrap sai do ar: seus nós se espalham pelos demais, sem sobrecarregar um vizinho.
const down = boots[0];
const failover = await load(() => boots.filter(b => b !== down));
const moved = all.counts.get(down);
const worst = Math.max(...[...failover.counts].filter(([b]) => b !== down).map(([b, v]) => v - all.counts.get(b)));
console.log(`queda de um bootstrap: ${moved} nós redistribuídos, o que mais recebeu ganhou ${worst}`);
assert.ok(failover.ratio <= 2 && worst <= Math.max(10, moved / 4));
console.log('OK carga equilibrada entre bootstraps pela faixa de ID');

// Escolha do bootstrap de casa no cliente (p2p/network.js), com um nó de mentira.
{
  globalThis.location ??= new URL('https://app.zypay.com.br/');
  const { Network } = await import('../p2p/network.js');
  const now = Date.now(), day = 86400000;
  const fake = (explicit, federated, verified = []) => ({
    id: ids[0], closed: false, logs: [], log(m) { this.logs.push(m); },
    verified: new Set(verified), federated: new Map(federated),
    bootstrap: { explicit, manual: [], url: 'https://app.zypay.com.br/p2p/bootstrap.php', preferred: 'https://app.zypay.com.br/p2p/bootstrap.php', nextReturn: 9e15 },
    homeCandidates: Network.prototype.homeCandidates
  });
  const old = ['https://velho.example.org/p2p/bootstrap.php', { at: now - 2 * day, failures: 0 }];
  const young = ['https://novo.example.org/p2p/bootstrap.php', { at: now - 3600000, failures: 0 }];
  const failing = ['https://falha.example.org/p2p/bootstrap.php', { at: now - 2 * day, failures: 1 }];
  const n = fake(false, [old, young, failing]);
  assert.deepEqual(n.homeCandidates(now).sort(), ['https://app.zypay.com.br/p2p/bootstrap.php', old[0]].sort());
  await Network.prototype.chooseHome.call(n, now);
  const [expected] = await responsible(ids[0], n.homeCandidates(now), 1);
  assert.equal(n.bootstrap.preferred, expected);
  if (expected !== 'https://app.zypay.com.br/p2p/bootstrap.php') assert.equal(n.bootstrap.nextReturn, 0);
  // Escolha explícita do usuário nunca é trocada.
  const pinned = fake(true, [old]);
  await Network.prototype.chooseHome.call(pinned, now);
  assert.equal(pinned.bootstrap.preferred, 'https://app.zypay.com.br/p2p/bootstrap.php');
  // Um único candidato: nada muda.
  const alone = fake(false, [young]);
  await Network.prototype.chooseHome.call(alone, now);
  assert.equal(alone.bootstrap.preferred, 'https://app.zypay.com.br/p2p/bootstrap.php');
  console.log('OK casa pela faixa do ID: só divulgados com 24 h e sem falhas, escolha do usuário preservada');
}
