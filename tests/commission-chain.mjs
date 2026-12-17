// A carteira das taxas é fixa. Um cliente alterado que mude o destino da comissão
// tem as transações recusadas pela contraparte, que confere a prova na Celo.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const fixed = '0x2994468a60f4843986bc0c7C604d2478aD7bDB46';
const { commissionAddress, fee } = await import('../payments/rules.js');
assert.equal(commissionAddress, fixed);
// O bootstrap responde ao desafio com a mesma carteira, e os votos exigem essa resposta.
assert.ok(readFileSync(new URL('../p2p/bootstrap.php', import.meta.url), 'utf8').includes("'commission' => '" + fixed + "'"));
const { majority } = await import('../payments/majority.js');
const release = 'a'.repeat(64);
assert.throws(() => majority([{ who: 'x', role: 'node', commission: '0x' + '1'.repeat(40), release }],
  { commission: fixed, release }), /comissão/);
assert.throws(() => majority([{ who: 'x', role: 'node', commission: fixed, release }],
  { commission: '0x' + '1'.repeat(40), release }), /comissão/);

const { confirmed, token } = await import('../payments/celo.js');
const adapter = '0x2f25deb3848c207fc8e0c34035b3ba7fc157602b';
const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const padded = a => a.toLowerCase().slice(2).padStart(64, '0');
const input = (to, n, tag) => '0xa9059cbb' + padded(to) + n.toString(16).padStart(64, '0') + tag;
const from = '0x' + 'a'.repeat(40), to = '0x' + 'b'.repeat(40);
const deal = { from, to, gross: 200000, kind: 'zypay', probe: 0, audit: 0, node: 'n', client: 'c', id: 'i' };
const tag = 'c'.repeat(64), net = deal.gross - fee(deal.gross);

function chain(commissionDest) {
  const steps = [[to, net, tag], [commissionDest, fee(deal.gross), tag]];
  const txs = new Map();
  steps.forEach(([dest, amount, ref], i) => {
    const hash = '0x' + String(i + 1).repeat(64);
    const pos = { blockNumber: '0x' + (16 + i).toString(16), blockHash: '0x' + String(i + 5).repeat(64), transactionIndex: '0x0' };
    txs.set(hash, {
      tx: { ...pos, hash, nonce: '0x' + (4 + i).toString(16), chainId: '0xa4ec', type: '0x7b', value: '0x0', from, to: token,
        input: input(dest, amount, ref), feeCurrency: adapter },
      r: { ...pos, transactionHash: hash, status: '0x1', from, to: token, logs: [{ ...pos, transactionHash: hash,
        address: token, removed: false, topics: [transfer, '0x' + padded(from), '0x' + padded(dest)],
        data: '0x' + amount.toString(16).padStart(64, '0') }] }
    });
  });
  globalThis.fetch = async (url, { body }) => {
    const { id, method, params } = JSON.parse(body);
    const result = method === 'eth_chainId' ? '0xa4ec' : method === 'eth_blockNumber' ? '0x100' :
      method === 'eth_getTransactionByHash' ? txs.get(params[0])?.tx : txs.get(params[0])?.r;
    return Response.json({ jsonrpc: '2.0', id, result });
  };
  return [...txs.keys()];
}

assert.equal(await confirmed(deal, tag, net, chain(fixed)), true);
await assert.rejects(confirmed(deal, tag, net, chain('0x' + 'd'.repeat(40))), /não corresponde/);
console.log('OK carteira de taxas fixa no cliente, no bootstrap e nos votos; desvio da comissão recusado na prova on-chain');
