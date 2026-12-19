// Testes e simulações de ataque do ZypayEscrowV3 numa EVM local (ganache).
// Uso: cd contracts && node build.mjs && node --test test/escrow-v3.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ganache from 'ganache';
import { ethers } from 'ethers';

const art = n => JSON.parse(readFileSync(new URL(`../build/${n}.json`, import.meta.url)));
const FEE = '0x2994468a60f4843986bc0c7C604d2478aD7bDB46';
const DAY = 86400, STAKE = 10_000_000n;
const PAY = 1, RECEIVE = 2, DONE = 1, VOID = 2;
const S = { None: 0, Open: 1, Done: 2, Void: 3 };
const iface = new ethers.Interface(art('ZypayEscrowV3').abi);
const coder = ethers.AbiCoder.defaultAbiCoder();
const TERMS = 'tuple(bytes32 salt,address mediator,address client,uint8 kind,uint128 amount,uint128 fee,uint128 gas,uint128 advance,uint128 reward,uint64 cents,bytes32 pix,uint64 window)';
const NO_AUTH = [0, 0, 0, ethers.ZeroHash, ethers.ZeroHash];

async function setup({ witnesses = 9 } = {}) {
  const n = 4 + witnesses;
  const keys = Array.from({ length: n }, (_, i) => ethers.zeroPadValue(ethers.toBeHex((i + 1) * 7919), 32));
  const g = ganache.provider({ logging: { quiet: true }, chain: { chainId: 1337, vmErrorsOnRPCResponse: true },
    wallet: { accounts: keys.map(secretKey => ({ secretKey, balance: ethers.toBeHex(ethers.parseEther('100')) })) } });
  const provider = new ethers.BrowserProvider(g, undefined, { cacheTimeout: -1 });
  const signers = keys.map(k => new ethers.Wallet(k, provider));
  const wallets = keys.map(k => new ethers.Wallet(k));
  const [deployer, mediator, client, stranger] = signers;
  const tok = art('MockUSDC3'), esc = art('ZypayEscrowV3');
  const usdc = await (await new ethers.ContractFactory(tok.abi, tok.bytecode, deployer).deploy()).waitForDeployment();
  const escrow = await (await new ethers.ContractFactory(esc.abi, esc.bytecode, deployer).deploy(await usdc.getAddress(), STAKE)).waitForDeployment();
  const E = await escrow.getAddress();
  for (const s of signers) await usdc.mint(await s.getAddress(), 1_000_000_000n);
  const W = signers.slice(4), WK = wallets.slice(4);
  for (const w of W) {
    await usdc.connect(w).approve(E, ethers.MaxUint256);
    await escrow.connect(w).join('https://w.example/p2p/bootstrap.php', NO_AUTH);
  }
  await usdc.connect(mediator).approve(E, ethers.MaxUint256);
  const warp = async sec => { await provider.send('evm_increaseTime', [sec]); await provider.send('evm_mine', []); };
  const mine = async k => { for (let i = 0; i < k; i++) await provider.send('evm_mine', []); };
  await warp(DAY + 1);
  const bal = async a => usdc.balanceOf(typeof a === 'string' ? a : await a.getAddress());
  const m = await mediator.getAddress(), c = await client.getAddress();
  const now = async () => Number((await provider.send('eth_getBlockByNumber', ['latest', false])).timestamp);
  // Autorização EIP-3009 do depositante (nonce = identificador da negociação).
  const auth = async (wallet, value, nonce, { validAfter = 0, validBefore } = {}) => {
    validBefore ??= (await now()) + 30 * DAY;
    const dom = await usdc.DOMAIN_SEPARATOR();
    const th = await usdc.RECEIVE_WITH_AUTHORIZATION_TYPEHASH();
    const struct = ethers.keccak256(coder.encode(['bytes32', 'address', 'address', 'uint256', 'uint256', 'uint256', 'bytes32'],
      [th, wallet.address, E, value, validAfter, validBefore, nonce]));
    const sig = wallet.signingKey.sign(ethers.keccak256(ethers.concat(['0x1901', dom, struct])));
    return [validAfter, validBefore, sig.v, sig.r, sig.s];
  };
  const terms = (o = {}) => ({ salt: ethers.hexlify(ethers.randomBytes(32)), mediator: m, client: c, kind: PAY,
    amount: 1_000_000n, fee: 5_000n, gas: 20_000n, advance: 0n, reward: 10_000n, cents: 550n,
    pix: ethers.sha256(ethers.toUtf8Bytes('000201...' + Math.random())), window: 60n, ...o });
  const arr = t => [t.salt, t.mediator, t.client, t.kind, t.amount, t.fee, t.gas, t.advance, t.reward, t.cents, t.pix, t.window];
  const idOf = t => ethers.keccak256(coder.encode([TERMS], [arr(t)]));
  const deposit = t => t.kind === PAY ? t.amount + t.fee + t.gas + t.reward : t.amount;
  const open = async (o = {}, { by = mediator, authWallet, a } = {}) => {
    const t = terms(o);
    const id = idOf(t);
    const payer = t.kind === PAY ? wallets[2] : wallets[1];
    a ??= await auth(authWallet || payer, deposit(t), id);
    await escrow.connect(by).open(arr(t), a);
    return { t, id };
  };
  const sigOf = async (wallet, id, verdict, ref = ethers.ZeroHash) => {
    const d = await escrow.verdictDigest(id, verdict, ref);
    const s = wallet.signingKey.sign(d);
    return ethers.concat([s.r, s.s]);
  };
  const chosen = async id => {
    await mine(2);
    return (await escrow.witnessesOf(id)).map(Number);
  };
  const proof = async (id, verdict, ref, k, from) => {
    const list = from || await chosen(id);
    const sigs = [];
    for (const i of list.slice(0, k ?? Math.ceil(list.length * 2 / 3))) sigs.push(await sigOf(WK[i], id, verdict, ref));
    return ethers.concat(sigs);
  };
  return { escrow, usdc, provider, mediator, client, stranger, W, WK, wallets, warp, mine, bal, m, c, E, now, auth,
    terms, arr, idOf, open, sigOf, chosen, proof };
}
const state = async (escrow, id) => Number((await escrow.trades(id)).state);
const rejects = (p, name) => assert.rejects(p, e => {
  const data = typeof e?.info?.error?.data?.result === 'string' ? e.info.error.data.result : e?.data && typeof e.data === 'string' ? e.data : (JSON.stringify(e, (k, v) => typeof v === 'bigint' ? String(v) : v).match(/0x[0-9a-f]{8}(?:[0-9a-f]{64})*(?=")/) || [])[0];
  let got = e?.revert?.name;
  try { got ||= data && iface.parseError(data)?.name; } catch {}
  if (!got && /revert/i.test(String(e?.message))) got = 'revert';
  assert.equal(got, name, e.shortMessage || e.message);
  return true;
});
const ref = s => ethers.sha256(ethers.toUtf8Bytes('E2E-' + s));

test('v3: Pagar PIX com prova "feito" paga o mediador, credita testemunhas e acumula comissão', async () => {
  const x = await setup();
  const before = { m: await x.bal(x.m), c: await x.bal(x.c) };
  const { t, id } = await x.open();
  assert.equal(await x.bal(x.c), before.c - 1_035_000n);
  const list = await x.chosen(id);
  assert.equal(list.length, 7);
  const p = await x.proof(id, DONE, ref(1));
  await x.escrow.connect(x.stranger).complete(id, ref(1), p);
  assert.equal(await state(x.escrow, id), S.Done);
  assert.equal(await x.bal(x.m), before.m + 1_020_000n);
  assert.equal(await x.escrow.fees(), 5_000n + (t.reward % 5n));
  const share = t.reward / 5n;
  for (const i of list.slice(0, 5)) assert.equal(await x.escrow.rewards(x.WK[i].address), share);
  await x.escrow.connect(x.W[list[0]]).withdrawRewards();
  await x.escrow.connect(x.stranger).withdrawFees();
  assert.equal(await x.bal(FEE), 5_000n + (t.reward % 5n));
  assert.equal(await x.bal(x.E), STAKE * 9n + share * 4n);
});

test('v3: prova só existe a favor do mediador: "feito" no PAY e "anulado" no RECEIVE depois do prazo', async () => {
  const x = await setup();
  const pay = await x.open();
  await rejects(x.escrow.cancel(pay.id, await x.proof(pay.id, VOID, ethers.ZeroHash)), 'NotAllowed');
  const rec = await x.open({ kind: RECEIVE });
  await rejects(x.escrow.complete(rec.id, ref(1), await x.proof(rec.id, DONE, ref(1))), 'NotAllowed');
  const vp = await x.proof(rec.id, VOID, ethers.ZeroHash);
  await rejects(x.escrow.cancel(rec.id, vp), 'TooEarly');
  await x.warp(61);
  const m0 = await x.bal(x.m);
  await x.escrow.cancel(rec.id, vp);
  assert.equal(await state(x.escrow, rec.id), S.Void);
  assert.equal(await x.bal(x.m), m0 + 1_000_000n - 10_000n);
});

test('v3: prova sem maioria, de testemunha não sorteada, repetida ou de outro veredito é recusada', async () => {
  const x = await setup();
  const { id } = await x.open();
  const list = await x.chosen(id);
  await rejects(x.escrow.complete(id, ref(2), await x.proof(id, DONE, ref(2), 4)), 'BadProof');
  const outsider = [0, 1, 2, 3, 4, 5, 6, 7, 8].find(i => !list.includes(i));
  const sigs = [];
  for (const j of list.slice(0, 4)) sigs.push(await x.sigOf(x.WK[j], id, DONE, ref(2)));
  sigs.push(await x.sigOf(x.WK[outsider], id, DONE, ref(2)));
  await rejects(x.escrow.complete(id, ref(2), ethers.concat(sigs)), 'BadProof');
  const dup = [...sigs.slice(0, 4), sigs[0]];
  await rejects(x.escrow.complete(id, ref(2), ethers.concat(dup)), 'BadProof');
  // Assinaturas de "anulado" não servem como "feito", nem "feito" com outro ref.
  await rejects(x.escrow.complete(id, ref(2), await x.proof(id, VOID, ethers.ZeroHash)), 'BadProof');
  await rejects(x.escrow.complete(id, ref(3), await x.proof(id, DONE, ref(2))), 'BadProof');
  await rejects(x.escrow.cancel(id, await x.proof(id, DONE, ref(2))), 'NotAllowed');
  // Assinatura de outra negociação não serve.
  const other = await x.open();
  await rejects(x.escrow.complete(other.id, ref(2), await x.proof(id, DONE, ref(2), 5, await x.chosen(id))), 'BadProof');
  // Bytes truncados ou zerados.
  await rejects(x.escrow.complete(id, ref(2), '0x' + '00'.repeat(192)), 'BadProof');
  await rejects(x.escrow.complete(id, ref(2), '0x1234'), 'BadProof');
  await x.escrow.complete(id, ref(2), await x.proof(id, DONE, ref(2)));
});

test('v3: um mesmo PIX nunca prova duas negociações', async () => {
  const x = await setup();
  const a = await x.open(), b = await x.open();
  await x.escrow.complete(a.id, ref(9), await x.proof(a.id, DONE, ref(9)));
  await rejects(x.escrow.complete(b.id, ref(9), await x.proof(b.id, DONE, ref(9))), 'Invalid');
  await rejects(x.escrow.complete(b.id, ethers.ZeroHash, await x.proof(b.id, DONE, ethers.ZeroHash)), 'Invalid');
});

test('v3: testemunha que assina vereditos contraditórios perde a garantia e deixa de contar', async () => {
  const x = await setup();
  const { id } = await x.open();
  const list = await x.chosen(id);
  const i = list[0];
  const a = await x.sigOf(x.WK[i], id, DONE, ref(5)), b = await x.sigOf(x.WK[i], id, VOID, ethers.ZeroHash);
  const before = await x.bal(x.stranger);
  await rejects(x.escrow.slash(i, id, DONE, ref(5), a, DONE, ref(5), a), 'Invalid');
  await rejects(x.escrow.slash(list[1], id, DONE, ref(5), a, VOID, ethers.ZeroHash, b), 'BadProof');
  await x.escrow.connect(x.stranger).slash(i, id, DONE, ref(5), a, VOID, ethers.ZeroHash, b);
  assert.equal(await x.bal(x.stranger), before + STAKE / 2n);
  await rejects(x.escrow.connect(x.stranger).slash(i, id, DONE, ref(5), a, VOID, ethers.ZeroHash, b), 'Invalid');
  // A assinatura da punida derruba a prova; sem ela, as outras 3 ainda bastam.
  await rejects(x.escrow.complete(id, ref(5), await x.proof(id, DONE, ref(5), 5)), 'BadProof');
  const sigs = [];
  for (const j of list.slice(1, 6)) sigs.push(await x.sigOf(x.WK[j], id, DONE, ref(5)));
  await x.escrow.complete(id, ref(5), ethers.concat(sigs));
  // Dois "feito" com refs diferentes também é contradição.
  const w = list[1];
  await x.escrow.slash(w, id, DONE, ref(5), await x.sigOf(x.WK[w], id, DONE, ref(5)), DONE, ref(6), await x.sigOf(x.WK[w], id, DONE, ref(6)));
  // A punida só recupera o cadastro (nada de garantia) depois do prazo de saída.
  await rejects(x.escrow.connect(x.W[i]).withdrawStake(), 'TooEarly');
  await x.warp(4 * DAY);
  const wb = await x.bal(x.W[i]);
  await x.escrow.connect(x.W[i]).withdrawStake();
  assert.equal(await x.bal(x.W[i]), wb);
});

test('v3: autorização do cliente só vale para os termos assinados, uma vez e dentro da validade', async () => {
  const x = await setup();
  const t = x.terms();
  const id = x.idOf(t);
  const a = await x.auth(x.wallets[2], 1_035_000n, id);
  // Mediador troca o valor ou o código PIX: o identificador muda e a assinatura não confere.
  await assert.rejects(x.escrow.connect(x.mediator).open(x.arr({ ...t, amount: 2_000_000n, fee: 10_000n }), a));
  await assert.rejects(x.escrow.connect(x.mediator).open(x.arr({ ...t, pix: ethers.ZeroHash.replace(/0$/, '1') }), a));
  // Só o mediador abre.
  await rejects(x.escrow.connect(x.stranger).open(x.arr(t), a), 'NotAllowed');
  await x.escrow.connect(x.mediator).open(x.arr(t), a);
  await rejects(x.escrow.connect(x.mediator).open(x.arr(t), a), 'WrongState');
  // Autorização vencida.
  const t2 = x.terms();
  const late = await x.auth(x.wallets[2], 1_035_000n, x.idOf(t2), { validBefore: (await x.now()) + 5 });
  await x.warp(10);
  await assert.rejects(x.escrow.connect(x.mediator).open(x.arr(t2), late));
  // Assinada por outra pessoa.
  const t3 = x.terms();
  await assert.rejects(x.escrow.connect(x.mediator).open(x.arr(t3), await x.auth(x.wallets[3], 1_035_000n, x.idOf(t3))));
});

test('v3: termos fora das regras são recusados', async () => {
  const x = await setup();
  for (const o of [{ fee: 4_999n }, { gas: 50_001n }, { reward: 100_001n }, { window: 29n }, { window: 301n },
    { cents: 0n }, { pix: ethers.ZeroHash }, { kind: 3 }, { client: x.m }, { amount: 0n }, { advance: 1n },
    { kind: RECEIVE, amount: 40_000n, fee: 5_000n, gas: 20_000n, advance: 10_000n, reward: 5_000n }])
    await rejects(x.open(o), 'Invalid');
});

test('v3: sorteio ignora testemunhas novas, que pediram saída ou cadastradas depois da abertura', async () => {
  const x = await setup({ witnesses: 6 });
  // Duas saem antes da abertura; uma entra no mesmo momento (ativa só amanhã).
  await x.escrow.connect(x.W[0]).leave();
  await x.escrow.connect(x.W[1]).leave();
  await x.warp(1);
  const { id } = await x.open();
  await x.warp(1);
  await x.escrow.connect(x.W[2]).leave(); // depois da abertura: continua valendo
  const list = await x.chosen(id);
    assert.ok(!list.includes(0) && !list.includes(1));
  assert.deepEqual([...list].sort(), [2, 3, 4, 5]);
  const before = (await x.escrow.witnessesOf(id)).map(Number);
  await x.warp(4 * DAY);
  await x.escrow.connect(x.W[2]).withdrawStake();
  assert.deepEqual((await x.escrow.witnessesOf(id)).map(Number), before); // o sorteio não muda
  await rejects(x.escrow.connect(x.W[3]).withdrawStake(), 'TooEarly');
  // 4 sorteadas: maioria = 3.
  await rejects(x.escrow.complete(id, ref(8), await x.proof(id, DONE, ref(8), 2)), 'BadProof');
  await x.escrow.complete(id, ref(8), await x.proof(id, DONE, ref(8), 3));
});

test('v3: semente só existe depois do bloco seguinte e precisa ser gravada em 256 blocos', async () => {
  const x = await setup();
  const t = x.terms();
  const id = x.idOf(t);
  await x.provider.send('evm_setAutomine', [false]).catch(() => {});
  await x.provider.send('evm_setAutomine', [true]).catch(() => {});
  await x.escrow.connect(x.mediator).open(x.arr(t), await x.auth(x.wallets[2], 1_035_000n, id));
  await rejects(x.escrow.draw(id), 'NoSeed');
  assert.equal((await x.escrow.witnessesOf(id)).length, 0);
  await x.mine(2);
  const seed = await x.escrow.draw.staticCall(id);
  assert.notEqual(seed, ethers.ZeroHash);
  const late = await x.open();
  await x.mine(300);
  await rejects(x.escrow.draw(late.id), 'NoSeed');
  await rejects(x.escrow.complete(late.id, ref(7), '0x' + '11'.repeat(64)), 'NoSeed');
  await x.warp(700);
  await x.escrow.expire(late.id);
});

test('v3: sem veredito, o prazo encerra contra o mediador (PAY devolve em 3 min, RECEIVE paga o cliente em 3 h)', async () => {
  const x = await setup();
  const c0 = await x.bal(x.c);
  const pay = await x.open();
  const rec = await x.open({ kind: RECEIVE, advance: 20_000n });
  const m1 = await x.bal(x.m);
  await x.warp(60 + 170);
  await rejects(x.escrow.expire(pay.id), 'TooEarly');
  await x.warp(20);
  await x.escrow.expire(pay.id);
  assert.equal(await x.bal(x.c), c0 + 20_000n); // tudo de volta + adiantamento do RECEIVE
  await rejects(x.escrow.expire(rec.id), 'TooEarly');
  await x.warp(3 * 3600);
  await x.escrow.expire(rec.id);
  // O mediador não provou que o PIX não chegou: o cliente recebe o valor (menos comissão e gás).
  assert.equal(await x.bal(x.c), c0 + 1_000_000n - 5_000n - 20_000n);
  assert.equal(await x.bal(x.m), m1 + 20_000n);
});

test('v3: Receber PIX entrega o adiantamento na abertura e divide o valor na liberação', async () => {
  const x = await setup();
  const c0 = await x.bal(x.c), m0 = await x.bal(x.m);
  const { t, id } = await x.open({ kind: RECEIVE, advance: 20_000n });
  assert.equal(await x.bal(x.c), c0 + 20_000n);
  assert.equal(await x.bal(x.m), m0 - 1_000_000n);
  await x.escrow.connect(x.mediator).release(id);
  assert.equal(await x.bal(x.c), c0 + 1_000_000n - t.fee - t.gas);
  assert.equal(await x.bal(x.m), m0 - 1_000_000n + t.gas);
  const v = await x.open({ kind: RECEIVE, advance: 20_000n });
  const m2 = await x.bal(x.m);
  const vp = await x.proof(v.id, VOID, ethers.ZeroHash);
  await x.warp(61);
  await x.escrow.cancel(v.id, vp);
  assert.equal(await x.bal(x.m), m2 + 1_000_000n - 20_000n - 10_000n);
});

test('v3: só quem perderia conclui por vontade própria e só quem ganharia desiste', async () => {
  const x = await setup();
  const pay = await x.open();
  await rejects(x.escrow.connect(x.mediator).release(pay.id), 'NotAllowed');
  await rejects(x.escrow.connect(x.client).abort(pay.id), 'NotAllowed');
  await rejects(x.escrow.connect(x.stranger).release(pay.id), 'NotAllowed');
  const c0 = await x.bal(x.c);
  await x.escrow.connect(x.client).release(pay.id);
  assert.equal(await x.bal(x.c), c0 + 10_000n); // a recompensa volta: não houve testemunho
  await rejects(x.escrow.connect(x.client).release(pay.id), 'WrongState');
  await rejects(x.escrow.cancel(pay.id, '0x'), 'WrongState');
  const rec = await x.open({ kind: RECEIVE });
  await rejects(x.escrow.connect(x.client).release(rec.id), 'NotAllowed');
  await rejects(x.escrow.connect(x.mediator).abort(rec.id), 'NotAllowed');
  await x.escrow.connect(x.client).abort(rec.id);
  const pay2 = await x.open();
  await x.escrow.connect(x.mediator).abort(pay2.id);
  assert.equal(await state(x.escrow, pay2.id), S.Void);
});

test('v3: carteira de taxas bloqueada não trava negociações', async () => {
  const x = await setup();
  await x.usdc.blacklist(FEE, true);
  const { id } = await x.open();
  await x.escrow.complete(id, ref(12), await x.proof(id, DONE, ref(12)));
  await assert.rejects(x.escrow.withdrawFees());
  await x.usdc.blacklist(FEE, false);
  await x.escrow.withdrawFees();
  await rejects(x.escrow.withdrawFees(), 'Invalid');
});

test('v3: simulação aleatória mantém o saldo do contrato igual ao devido', async () => {
  const x = await setup();
  let open = [];
  for (let round = 0; round < 24; round++) {
    const kind = round % 2 ? PAY : RECEIVE;
    open.push(await x.open({ kind, advance: kind === RECEIVE ? 15_000n : 0n, amount: BigInt(100_000 + round * 37_000) , fee: 5_000n }));
    if (round % 3 === 2) {
      const pick = open.splice(0, 2);
      await x.warp(61);
      for (const o of pick) {
        if (o.t.kind === PAY) await x.escrow.complete(o.id, ref('r' + round + o.id), await x.proof(o.id, DONE, ref('r' + round + o.id)));
        else await x.escrow.cancel(o.id, await x.proof(o.id, VOID, ethers.ZeroHash));
      }
    }
  }
  await x.warp(DAY + 400);
  for (const o of open) await x.escrow.expire(o.id);
  let owed = await x.escrow.fees() + STAKE * 9n;
  for (const w of x.WK) owed += await x.escrow.rewards(w.address);
  assert.equal(await x.bal(x.E), owed);
});
