// payments/escrow.js sem dependências externas. Os testes com o contrato real ficam em contracts/ (npm test).
import assert from 'node:assert/strict';
import { getPublicKey, recoverPublicKeyAsync } from '../auth/vendor/secp256k1/index.js';
import * as E from '../payments/escrow.js';

assert.equal(E.escrowActive(), false, 'sem contrato na rede principal, o fluxo atual (com envio de teste) continua');
assert.equal(E.escrowAddress(42220), null);
const id = E.tradeId('ab'.repeat(32));
assert.match(id, /^0x[0-9a-f]{64}$/);
assert.notEqual(id, E.tradeId('cd'.repeat(32)));
assert.equal(E.calls.fund(id).slice(0, 10), '0x' + E.calls.fund(id).slice(2, 10));
assert.equal(E.calls.act(id, 0).length, 2 + 8 + 64 * 4);
assert.equal(E.minBond(1_000_000), 200_000);
const secret = new Uint8Array(32).fill(7), contract = '0x' + '12'.repeat(20);
const sig = await E.signAction(secret, 42220, contract, id, E.Action.MarkPaid);
assert.match(sig, /^0x[0-9a-f]{128}(1b|1c)$/);
const raw = Uint8Array.from([parseInt(sig.slice(130), 16) - 27, ...sig.slice(2, 130).match(/../g).map(h => parseInt(h, 16))]);
const pub = await recoverPublicKeyAsync(raw, E.actionDigest(42220, contract, id, 0), { prehash: false });
assert.deepEqual(Array.from(pub), Array.from(getPublicKey(secret)), 'a assinatura recupera a carteira');
assert.throws(() => E.decodeTrade('0x12'), /inválida/);
console.log('OK escrow: desligado na rede principal, ids, calldata e assinatura das ações');
