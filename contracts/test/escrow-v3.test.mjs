// Testes e simulações de ataque do ZypayEscrowV3 numa EVM local (ganache).
// Uso: cd contracts && node build.mjs && node --test test/escrow-v3.test.mjs
// Cada teste cita o achado da auditoria externa (ZYP-xxx) que cobre, quando houver.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ganache from 'ganache';
import { ethers } from 'ethers';

const art = n => JSON.parse(readFileSync(new URL(`../build/${n}.json`, import.meta.url)));
const FEE = '0x2994468a60f4843986bc0c7C604d2478aD7bDB46';
const DAY = 86400, STAKE = 10_000_000n;
const PAY = 1, RECEIVE = 2, DONE = 1, VOID = 2;
const PROOF = 1, DISPUTE = 2, FINAL = 3, UPHOLD = 1, REJECT = 2;
const S = { None: 0, Open: 1, Proven: 2, Escalated: 3, Done: 4, Void: 5 };
const Z = ethers.ZeroHash;
const iface = new ethers.Interface(art('ZypayEscrowV3').abi);
const coder = ethers.AbiCoder.defaultAbiCoder();
const TERMS = 'tuple(bytes32 salt,address mediator,address client,uint8 kind,uint128 amount,uint128 fee,uint128 gas,uint128 advance,uint128 reward,uint64 cents,bytes32 pix,uint64 window)';
const NO_AUTH = [0, 0, 0, Z, Z];

async function setup({ witnesses = 24 } = {}) {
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
  const m = await mediator.getAddress(), c = await client.getAddress(), st = await stranger.getAddress();
  const now = async () => Number((await provider.send('eth_getBlockByNumber', ['latest', false])).timestamp);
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
    amount: 1_000_000n, fee: 5_000n, gas: 20_000n, advance: 0n, reward: 14_000n, cents: 550n,
    pix: ethers.sha256(ethers.toUtf8Bytes('000201...' + Math.random())), window: 60n, ...o });
  const arr = t => [t.salt, t.mediator, t.client, t.kind, t.amount, t.fee, t.gas, t.advance, t.reward, t.cents, t.pix, t.window];
  const idOf = t => ethers.keccak256(coder.encode([TERMS], [arr(t)]));
  const deposit = t => t.kind === PAY ? t.amount + t.fee + t.gas + t.reward : t.amount;
  const open = async (o = {}) => {
    const t = terms(o);
    const id = idOf(t);
    const by = t.mediator === st ? stranger : mediator;
    const payer = t.kind === PAY ? wallets.find(w => w.address === t.client) : wallets.find(w => w.address === t.mediator);
    await escrow.connect(by).open(arr(t), await auth(payer, deposit(t), id));
    return { t, id };
  };
  const sign = async (wallet, id, type, verdict, ref = Z) => {
    const s = wallet.signingKey.sign(await escrow.digest(id, type, verdict, ref));
    return ethers.concat([s.r, s.s]);
  };
  const chosen = async id => { await mine(2); return (await escrow.committee(id)).map(Number); };
  const chosen2 = async id => { await mine(2); return (await escrow.committee2(id)).map(Number); };
  const alive = async list => { const out = []; for (const i of list) if (!(await escrow.witness(i)).slashed) out.push(i); return out; };
  // Assinaturas das k primeiras testemunhas de uma lista (padrão: comitê atual).
  const proof = async (id, verdict, ref, k = 7, list, type = PROOF) => {
    list ??= await chosen(id);
    const sigs = [];
    for (const i of list.slice(0, k)) sigs.push(await sign(WK[i], id, type, verdict, ref));
    return ethers.concat(sigs);
  };
  // Tudo que o contrato deve: comissão + garantias vivas + owed + depósitos de negociações abertas.
  const liabilities = async (openIds = []) => {
    let total = await escrow.fees() + await escrow.stakes();
    for (const w of wallets) total += await escrow.owed(w.address);
    for (const id of openIds) {
      const t = await escrow.trades(id);
      if ([S.Open, S.Proven, S.Escalated].includes(Number(t.state)))
        total += Number(t.kind) === PAY ? t.amount + t.fee + t.gas + t.reward : t.amount - t.advance;
    }
    return total;
  };
  return { escrow, usdc, provider, mediator, client, stranger, W, WK, wallets, warp, mine, bal, m, c, st, E, now, auth,
    terms, arr, idOf, open, sign, chosen, chosen2, alive, proof, liabilities };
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

test('v3: 7 de 7 assinaturas: 90 s para o cliente contestar, depois paga o mediador, credita testemunhas e acumula comissão', async () => {
  const x = await setup();
  const before = { m: await x.bal(x.m), c: await x.bal(x.c) };
  const { t, id } = await x.open();
  assert.equal(await x.bal(x.c), before.c - 1_039_000n);
  const list = await x.chosen(id);
  assert.equal(list.length, 7);
  await x.escrow.connect(x.stranger).prove(id, DONE, ref(1), await x.proof(id, DONE, ref(1)));
  assert.equal(await state(x.escrow, id), S.Proven);
  // Com 7 de 7 não sobra sorteada para contestar; só o cliente pode.
  for (let p = 0; p < 7; p++) await rejects(x.escrow.challenge(id, p, await x.sign(x.WK[list[p]], id, DISPUTE, DONE, ref(1))), 'Invalid');
  await rejects(x.escrow.finalize(id), 'TooEarly');
  await x.warp(91);
  await x.escrow.connect(x.stranger).finalize(id);
  assert.equal(await state(x.escrow, id), S.Done);
  assert.equal(await x.bal(x.m), before.m + 1_020_000n);
  assert.equal(await x.escrow.fees(), 5_000n);
  for (const i of list) assert.equal(await x.escrow.owed(x.WK[i].address), t.reward / 7n);
  await x.escrow.connect(x.W[list[0]]).claimOwed();
  await rejects(x.escrow.connect(x.W[list[0]]).claimOwed(), 'Invalid');
  await x.escrow.connect(x.stranger).withdrawFees();
  assert.equal(await x.bal(FEE), 5_000n);
  assert.equal(await x.bal(x.E), await x.liabilities());
});

test('v3: prova só existe a favor do mediador: "feito" no PAY e "anulado" no RECEIVE depois do prazo', async () => {
  const x = await setup();
  const pay = await x.open();
  await rejects(x.escrow.prove(pay.id, VOID, Z, await x.proof(pay.id, VOID, Z)), 'NotAllowed');
  const rec = await x.open({ kind: RECEIVE });
  await rejects(x.escrow.prove(rec.id, DONE, ref(1), await x.proof(rec.id, DONE, ref(1))), 'NotAllowed');
  await rejects(x.escrow.prove(rec.id, VOID, ref(1), await x.proof(rec.id, VOID, ref(1))), 'NotAllowed');
  const vp = await x.proof(rec.id, VOID, Z);
  await rejects(x.escrow.prove(rec.id, VOID, Z, vp), 'TooEarly');
  await x.warp(61);
  const m0 = await x.bal(x.m);
  await x.escrow.prove(rec.id, VOID, Z, vp);
  await x.warp(91);
  await x.escrow.finalize(rec.id);
  assert.equal(await state(x.escrow, rec.id), S.Void);
  assert.equal(await x.bal(x.m), m0 + 1_000_000n - 14_000n);
});

test('v3: prova com menos de 5, de não sorteada, repetida, de outra fase ou de outra negociação é recusada', async () => {
  const x = await setup();
  const { id } = await x.open();
  const list = await x.chosen(id);
  await rejects(x.escrow.prove(id, DONE, ref(2), await x.proof(id, DONE, ref(2), 4)), 'BadProof');
  const outsider = [...Array(24).keys()].find(i => !list.includes(i));
  const four = [];
  for (const j of list.slice(0, 4)) four.push(await x.sign(x.WK[j], id, PROOF, DONE, ref(2)));
  await rejects(x.escrow.prove(id, DONE, ref(2), ethers.concat([...four, await x.sign(x.WK[outsider], id, PROOF, DONE, ref(2))])), 'BadProof');
  await rejects(x.escrow.prove(id, DONE, ref(2), ethers.concat([...four, four[0]])), 'BadProof');
  // Assinatura de contestação ou da segunda rodada não serve como prova (domínios separados, ZYP-005).
  await rejects(x.escrow.prove(id, DONE, ref(2), await x.proof(id, DONE, ref(2), 7, list, DISPUTE)), 'BadProof');
  await rejects(x.escrow.prove(id, DONE, ref(2), await x.proof(id, UPHOLD, ref(2), 7, list, FINAL)), 'BadProof');
  await rejects(x.escrow.prove(id, DONE, ref(3), await x.proof(id, DONE, ref(2))), 'BadProof');
  const other = await x.open();
  await x.mine(2);
  await rejects(x.escrow.prove(other.id, DONE, ref(2), await x.proof(id, DONE, ref(2), 7, list)), 'BadProof');
  await rejects(x.escrow.prove(id, DONE, ref(2), '0x' + '00'.repeat(320)), 'BadProof');
  await rejects(x.escrow.prove(id, DONE, ref(2), '0x1234'), 'BadProof');
  await rejects(x.escrow.prove(id, DONE, ref(2), '0x' + '11'.repeat(64 * 8)), 'BadProof');
  await x.escrow.prove(id, DONE, ref(2), await x.proof(id, DONE, ref(2)));
});

test('v3: um mesmo PIX nunca prova duas negociações do mesmo mediador; outro mediador não queima o E2E (ZYP-006)', async () => {
  const x = await setup();
  const a = await x.open(), b = await x.open(), other = await x.open({ mediator: x.st });
  await x.escrow.prove(a.id, DONE, ref(9), await x.proof(a.id, DONE, ref(9)));
  await rejects(x.escrow.prove(b.id, DONE, ref(9), await x.proof(b.id, DONE, ref(9))), 'Invalid');
  await rejects(x.escrow.prove(b.id, DONE, Z, await x.proof(b.id, DONE, Z)), 'NotAllowed');
  assert.equal(await x.escrow.usedRef(ethers.keccak256(coder.encode(['address', 'bytes32'], [x.m, ref(9)]))), true);
  // Prova "feita" por outro mediador com o mesmo E2E não impede o dono do E2E (a chave inclui o mediador).
  await x.escrow.prove(other.id, DONE, ref(10), await x.proof(other.id, DONE, ref(10)));
  const c = await x.open();
  await x.escrow.prove(c.id, DONE, ref(10), await x.proof(c.id, DONE, ref(10)));
});

test('v3: 5 ou 6 assinaturas abrem 90 s de contestação; sem contestação, qualquer um conclui', async () => {
  const x = await setup();
  const { t, id } = await x.open();
  const list = await x.chosen(id);
  await x.escrow.prove(id, DONE, ref(3), await x.proof(id, DONE, ref(3), 5));
  assert.equal(await state(x.escrow, id), S.Proven);
  await rejects(x.escrow.finalize(id), 'TooEarly');
  await rejects(x.escrow.expire(id), 'WrongState');
  await rejects(x.escrow.prove(id, DONE, ref(3), await x.proof(id, DONE, ref(3))), 'WrongState');
  // Quem assinou não contesta; quem não foi sorteada também não.
  await rejects(x.escrow.challenge(id, 0, await x.sign(x.WK[list[0]], id, DISPUTE, DONE, ref(3))), 'Invalid');
  const outsider = [...Array(24).keys()].find(i => !list.includes(i));
  await rejects(x.escrow.challenge(id, 5, await x.sign(x.WK[outsider], id, DISPUTE, DONE, ref(3))), 'BadProof');
  // A contestação precisa citar exatamente o veredito e o ref provados.
  await rejects(x.escrow.challenge(id, 5, await x.sign(x.WK[list[5]], id, DISPUTE, DONE, ref(4))), 'BadProof');
  await x.warp(91);
  await rejects(x.escrow.challenge(id, 5, await x.sign(x.WK[list[5]], id, DISPUTE, DONE, ref(3))), 'TooLate');
  const m0 = await x.bal(x.m);
  await x.escrow.connect(x.stranger).finalize(id);
  assert.equal(await state(x.escrow, id), S.Done);
  assert.equal(await x.bal(x.m), m0 + 1_020_000n);
  for (const i of list.slice(0, 5)) assert.equal(await x.escrow.owed(x.WK[i].address), t.reward / 5n);
  for (const i of list.slice(5)) assert.equal(await x.escrow.owed(x.WK[i].address), 0n);
  assert.equal(await x.bal(x.E), await x.liabilities());
});

test('v3: ataque com 5 testemunhas compradas: a honesta contesta, o 2º comitê recusa e as 5 perdem a garantia (ZYP-002)', async () => {
  const x = await setup();
  const { id } = await x.open();
  const list = await x.chosen(id);
  // Mediador desonesto e 5 testemunhas "provam" um PIX que não existe.
  await x.escrow.prove(id, DONE, ref('falso'), await x.proof(id, DONE, ref('falso'), 5));
  const c0 = await x.bal(x.c);
  await x.escrow.challenge(id, 6, await x.sign(x.WK[list[6]], id, DISPUTE, DONE, ref('falso')));
  assert.equal(await state(x.escrow, id), S.Escalated);
  await rejects(x.escrow.connect(x.stranger).release(id), 'NotAllowed');
  const list2 = await x.chosen2(id);
  assert.ok(list2.length >= 10, 'segunda rodada com pelo menos 10');
  assert.ok(list2.every(i => !list.includes(i)), 'segunda rodada sem ninguém do primeiro comitê');
  const k = Math.ceil(list2.length * 2 / 3);
  await rejects(x.escrow.resolve(id, false, await x.proof(id, REJECT, ref('falso'), k - 1, list2, FINAL)), 'BadProof');
  // As compradas do 1º comitê não votam na 2ª rodada.
  await rejects(x.escrow.resolve(id, true, await x.proof(id, UPHOLD, ref('falso'), 5, list, FINAL)), 'BadProof');
  await x.escrow.resolve(id, false, await x.proof(id, REJECT, ref('falso'), k, list2, FINAL));
  assert.equal(await state(x.escrow, id), S.Void);
  assert.equal(await x.bal(x.c), c0 + 1_039_000n - 14_000n); // tudo de volta menos a recompensa da 2ª rodada
  for (const i of list.slice(0, 5)) assert.equal((await x.escrow.witness(i)).slashed, true);
  assert.equal((await x.escrow.witness(list[6])).slashed, false);
  // A contestadora recebe metade de cada garantia punida; a outra metade vai para a comissão.
  assert.equal(await x.escrow.owed(x.WK[list[6]].address), 5n * STAKE / 2n);
  assert.ok(await x.escrow.fees() >= 5n * STAKE / 2n);
  await x.warp(4 * DAY);
  const wb = await x.bal(x.W[list[0]]);
  await x.escrow.connect(x.W[list[0]]).withdrawStake();
  assert.equal(await x.bal(x.W[list[0]]), wb); // punida não recebe garantia
  assert.equal(await x.bal(x.E), await x.liabilities());
});

test('v3: contestação falsa: o 2º comitê confirma, quem contestou perde a garantia e o mediador recebe metade', async () => {
  const x = await setup();
  const { id } = await x.open({ kind: RECEIVE, advance: 10_000n });
  await x.warp(61);
  const list = await x.chosen(id);
  await x.escrow.prove(id, VOID, Z, await x.proof(id, VOID, Z, 6));
  await x.escrow.challenge(id, 6, await x.sign(x.WK[list[6]], id, DISPUTE, VOID, Z));
  const list2 = await x.chosen2(id);
  const m0 = await x.bal(x.m);
  await x.escrow.resolve(id, true, await x.proof(id, UPHOLD, Z, list2.length, list2, FINAL));
  assert.equal(await state(x.escrow, id), S.Void);
  assert.equal(await x.bal(x.m), m0 + 1_000_000n - 10_000n - 14_000n);
  assert.equal((await x.escrow.witness(list[6])).slashed, true);
  assert.equal(await x.escrow.owed(x.m), STAKE / 2n);
  for (const i of list.slice(0, 6)) assert.equal((await x.escrow.witness(i)).slashed, false);
  assert.equal(await x.bal(x.E), await x.liabilities());
});

test('v3: mediador some na 2ª rodada: encerra contra ele e quem assinou paga multa de 20%, sem perder tudo (ZYP-004/005)', async () => {
  const x = await setup();
  const { id } = await x.open();
  const list = await x.chosen(id);
  await x.escrow.prove(id, DONE, ref(11), await x.proof(id, DONE, ref(11), 5));
  await x.escrow.challenge(id, 5, await x.sign(x.WK[list[5]], id, DISPUTE, DONE, ref(11)));
  await rejects(x.escrow.finalize(id), 'TooEarly');
  const c0 = await x.bal(x.c);
  await x.warp(3601);
  await rejects(x.escrow.resolve(id, true, '0x'), 'TooLate');
  await x.escrow.finalize(id);
  assert.equal(await state(x.escrow, id), S.Void);
  assert.equal(await x.bal(x.c), c0 + 1_039_000n);
  for (let i = 0; i < 24; i++) assert.equal((await x.escrow.witness(i)).slashed, false);
  for (const i of list.slice(0, 5)) {
    const w = await x.escrow.witness(i);
    assert.equal(w.lost, STAKE / 5n);
    assert.notEqual(w.exitAt, 0n); // fora dos próximos sorteios
  }
  assert.equal(await x.escrow.owed(x.WK[list[5]].address), 5n * STAKE / 10n);
  assert.equal(await x.bal(x.E), await x.liabilities());
  // Quem pagou multa recebe o resto ao sair.
  await x.warp(4 * DAY);
  const wb = await x.bal(x.W[list[0]]);
  await x.escrow.connect(x.W[list[0]]).withdrawStake();
  assert.equal(await x.bal(x.W[list[0]]), wb + STAKE - STAKE / 5n);
  assert.equal(await x.bal(x.E), await x.liabilities());
});

test('v3: semente da 2ª rodada perdida (256 blocos) vira bloco novo; nada fica travado', async () => {
  const x = await setup();
  const { id } = await x.open();
  const list = await x.chosen(id);
  await x.escrow.prove(id, DONE, ref(12), await x.proof(id, DONE, ref(12), 5));
  await x.escrow.challenge(id, 5, await x.sign(x.WK[list[5]], id, DISPUTE, DONE, ref(12)));
  await rejects(x.escrow.draw2(id), 'NoSeed');
  await x.mine(300);
  await rejects(x.escrow.resolve(id, true, '0x' + '11'.repeat(64)), 'NoSeed');
  await x.escrow.draw2(id); // marca bloco novo
  const list2 = await x.chosen2(id);
  assert.ok(list2.length >= 10);
  await x.escrow.resolve(id, true, await x.proof(id, UPHOLD, ref(12), list2.length, list2, FINAL));
  assert.equal(await state(x.escrow, id), S.Done);
});

test('v3: semente perdida conta como novo sorteio: no máximo 3, depois só o prazo decide', async () => {
  const x = await setup();
  const { id } = await x.open();
  await x.mine(300);
  await x.escrow.draw(id);
  assert.equal(Number((await x.escrow.trades(id)).round), 2);
  await x.mine(300);
  await x.escrow.draw(id);
  await x.mine(300);
  await rejects(x.escrow.draw(id), 'TooLate');
  await rejects(x.escrow.prove(id, DONE, ref(1), '0x' + '11'.repeat(64)), 'TooLate');
  await x.warp(400);
  await x.escrow.expire(id);
  assert.equal(await state(x.escrow, id), S.Void);
});

test('v3: cliente contesta "anulado" falso do Receber PIX: 2º comitê recusa, cliente recebe e as 7 perdem a garantia', async () => {
  const x = await setup();
  const { id } = await x.open({ kind: RECEIVE, advance: 10_000n });
  await x.warp(61);
  const list = await x.chosen(id);
  // Mediador e as 7 sorteadas mentem que o PIX não chegou (o pior caso: nenhuma sorteada honesta).
  await x.escrow.prove(id, VOID, Z, await x.proof(id, VOID, Z, 7));
  await rejects(x.escrow.connect(x.stranger).challengeByClient(id, NO_AUTH), 'NotAllowed');
  const bond = await x.escrow.bondOf(1_000_000n);
  assert.equal(bond, 100_000n);
  const c0 = await x.bal(x.c);
  await x.escrow.connect(x.client).challengeByClient(id, await x.auth(x.wallets[2], bond, ethers.keccak256(coder.encode(['string', 'bytes32'], ['ZypayChallenge/3', id]))));
  assert.equal(await x.bal(x.c), c0 - bond);
  assert.equal(await state(x.escrow, id), S.Escalated);
  await rejects(x.escrow.connect(x.client).challengeByClient(id, NO_AUTH), 'WrongState');
  const list2 = await x.chosen2(id);
  assert.ok(list2.every(i => !list.includes(i)));
  await x.escrow.resolve(id, false, await x.proof(id, REJECT, Z, Math.ceil(list2.length * 2 / 3), list2, FINAL));
  assert.equal(await state(x.escrow, id), S.Done);
  assert.equal(await x.bal(x.c), c0 + 1_000_000n - 5_000n - 20_000n - 10_000n - 14_000n);
  for (const i of list) assert.equal((await x.escrow.witness(i)).slashed, true);
  assert.equal(await x.escrow.owed(x.c), 7n * STAKE / 2n);
  assert.equal(await x.bal(x.E), await x.liabilities());
});

test('v3: contestação falsa do cliente: 2º comitê confirma e o depósito vai ao mediador', async () => {
  const x = await setup();
  const { id } = await x.open();
  await x.chosen(id);
  await x.escrow.prove(id, DONE, ref(40), await x.proof(id, DONE, ref(40), 7));
  const bond = await x.escrow.bondOf(1_000_000n);
  await x.escrow.connect(x.client).challengeByClient(id, await x.auth(x.wallets[2], bond, ethers.keccak256(coder.encode(['string', 'bytes32'], ['ZypayChallenge/3', id]))));
  const list2 = await x.chosen2(id);
  const m0 = await x.bal(x.m);
  await x.escrow.resolve(id, true, await x.proof(id, UPHOLD, ref(40), list2.length, list2, FINAL));
  assert.equal(await state(x.escrow, id), S.Done);
  assert.equal(await x.bal(x.m), m0 + 1_020_000n + bond);
  assert.equal(await x.bal(x.E), await x.liabilities());
});

test('v3: mediador e cliente nunca entram no próprio comitê', async () => {
  const x = await setup();
  for (let k = 0; k < 6; k++) {
    const { id } = await x.open({ kind: RECEIVE, client: x.WK[k].address });
    const list = await x.chosen(id);
    assert.equal(list.length, 7);
    assert.ok(!list.includes(k));
  }
});

test('v3: assinaturas incompatíveis dão punição; combinações honestas não (ZYP-005)', async () => {
  const x = await setup();
  const { id } = await x.open();
  const pair = async (idx, [ta, va, ra, tb, vb, rb]) => [idx, id, ta, va, ra, await x.sign(x.WK[idx], id, ta, va, ra), tb, vb, rb, await x.sign(x.WK[idx], id, tb, vb, rb)];
  const bad = [
    [PROOF, DONE, ref(5), PROOF, DONE, ref(6)],      // duas provas com E2E diferentes
    [PROOF, DONE, ref(5), PROOF, VOID, Z],           // "feito" e "anulado"
    [PROOF, DONE, ref(5), DISPUTE, DONE, ref(5)],    // prova e contesta a mesma coisa
    [PROOF, DONE, ref(5), FINAL, REJECT, ref(5)],    // prova e depois diz que não há prova
    [DISPUTE, DONE, ref(5), FINAL, UPHOLD, ref(5)],  // contesta e depois confirma
    [FINAL, UPHOLD, ref(5), FINAL, REJECT, ref(5)],  // confirma e recusa
  ];
  const ok = [
    [PROOF, DONE, ref(5), PROOF, DONE, ref(5)],      // a mesma mensagem duas vezes
    [PROOF, DONE, ref(5), FINAL, UPHOLD, ref(5)],    // provou e confirmou
    [DISPUTE, DONE, ref(5), FINAL, REJECT, ref(5)],  // contestou e recusou
    [PROOF, DONE, ref(5), DISPUTE, DONE, ref(6)],    // afirmações sobre E2E diferentes
    [4, DONE, ref(5), PROOF, VOID, Z],               // confirmação de cobrança (fora da blockchain) nunca é punida
    [PROOF, 0, ref(5), PROOF, DONE, ref(5)],         // veredito inexistente
  ];
  for (const o of ok) await rejects(x.escrow.slash(...await pair(3, o)), 'Invalid');
  const p = await pair(3, bad[0]);
  p[0] = 4; // assinaturas da testemunha 3 não punem a 4
  await rejects(x.escrow.slash(...p), 'BadProof');
  const before = await x.escrow.owed(x.st);
  for (const [k, b] of bad.entries()) {
    await x.escrow.connect(x.stranger).slash(...await pair(k + 3, b));
    assert.equal((await x.escrow.witness(k + 3)).slashed, true);
  }
  assert.equal(await x.escrow.owed(x.st), before + 6n * STAKE / 2n);
  await rejects(x.escrow.slash(...await pair(3, bad[0])), 'Invalid'); // não pune duas vezes
  assert.equal(await x.bal(x.E), await x.liabilities([id]));
});

test('v3: punida no comitê não assina; sem 5 válidas não há prova e o mediador pede outro comitê', async () => {
  const x = await setup();
  const { id } = await x.open();
  const list = await x.chosen(id);
  for (const i of list.slice(0, 3)) {
    const w = x.WK[i];
    await x.escrow.slash(i, id, PROOF, DONE, ref(1), await x.sign(w, id, PROOF, DONE, ref(1)), PROOF, DONE, ref(2), await x.sign(w, id, PROOF, DONE, ref(2)));
  }
  await rejects(x.escrow.prove(id, DONE, ref(7), await x.proof(id, DONE, ref(7), 5)), 'BadProof');
  await rejects(x.escrow.prove(id, DONE, ref(7), await x.proof(id, DONE, ref(7), 4, list.slice(3))), 'BadProof');
  await x.warp(61);
  await x.escrow.connect(x.mediator).redraw(id);
  const good = await x.alive(await x.chosen(id));
  if (good.length >= 5) {
    await x.escrow.prove(id, DONE, ref(7), await x.proof(id, DONE, ref(7), 5, good));
    assert.equal(await state(x.escrow, id), S.Proven);
  } else {
    await x.warp(400);
    await x.escrow.expire(id);
    assert.equal(await state(x.escrow, id), S.Void);
  }
});

test('v3: novo sorteio só pelo mediador, depois de 60 s, até 3 comitês; o prazo conta do último sorteio (ZYP-003/014)', async () => {
  const x = await setup();
  const { id } = await x.open();
  const first = await x.chosen(id);
  await rejects(x.escrow.connect(x.mediator).redraw(id), 'TooEarly');
  await x.warp(61);
  await rejects(x.escrow.connect(x.client).redraw(id), 'NotAllowed');
  await x.escrow.connect(x.mediator).redraw(id);
  await x.mine(2);
  await rejects(x.escrow.prove(id, DONE, ref(1), await x.proof(id, DONE, ref(1), 7, first)), 'BadProof');
  const second = await x.chosen(id);
  assert.notDeepEqual(second, first);
  await x.warp(61);
  await x.escrow.connect(x.mediator).redraw(id);
  await x.warp(61);
  await rejects(x.escrow.connect(x.mediator).redraw(id), 'TooLate');
  // Último sorteio há 61 s: o prazo do PAY é sorteio + 3 min.
  await x.warp(110);
  await rejects(x.escrow.expire(id), 'TooEarly');
  await x.warp(20);
  await x.escrow.expire(id);
  assert.equal(await state(x.escrow, id), S.Void);
});

test('v3: sem 22 testemunhas cadastradas nada abre; sem 7 elegíveis nenhuma prova vale (ZYP-001)', async () => {
  const small = await setup({ witnesses: 21 });
  await rejects(small.open(), 'NotEnoughWitnesses');
  const x = await setup({ witnesses: 22 });
  for (const w of x.W.slice(0, 16)) await x.escrow.connect(w).leave(); // sobram 6 elegíveis
  await x.warp(1);
  const { id } = await x.open();
  const list = await x.chosen(id);
  assert.ok(list.length <= 6 && list.every(i => i >= 16));
  await rejects(x.escrow.prove(id, DONE, ref(1), await x.proof(id, DONE, ref(1), list.length, list)), 'NotEnoughWitnesses');
});

test('v3: valor por negociação limitado a 2x a garantia de uma testemunha (ZYP-011)', async () => {
  const x = await setup();
  await rejects(x.open({ amount: 2n * STAKE + 1n, fee: 100_001n }), 'Invalid');
  const { id } = await x.open({ amount: 2n * STAKE, fee: 100_000n });
  assert.equal(await state(x.escrow, id), S.Open);
});

test('v3: sorteio ignora quem pediu saída antes da abertura; saídas posteriores não mudam o comitê', async () => {
  const x = await setup();
  await x.escrow.connect(x.W[0]).leave();
  await x.escrow.connect(x.W[1]).leave();
  await x.warp(1);
  const { id } = await x.open();
  await x.warp(1);
  for (const w of x.W.slice(2, 12)) await x.escrow.connect(w).leave();
  const list = await x.chosen(id);
  assert.ok(!list.includes(0) && !list.includes(1));
  await x.warp(4 * DAY);
  await x.escrow.connect(x.W[2]).withdrawStake();
  assert.deepEqual((await x.escrow.committee(id)).map(Number), list);
  await rejects(x.escrow.connect(x.W[13]).withdrawStake(), 'TooEarly');
  await rejects(x.escrow.connect(x.W[2]).withdrawStake(), 'NotAllowed');
});

test('v3: semente só existe depois do bloco seguinte; perdida, vira bloco novo', async () => {
  const x = await setup();
  const t = x.terms();
  const id = x.idOf(t);
  await x.escrow.connect(x.mediator).open(x.arr(t), await x.auth(x.wallets[2], 1_039_000n, id));
  await rejects(x.escrow.draw(id), 'NoSeed');
  assert.equal((await x.escrow.committee(id)).length, 0);
  await x.mine(2);
  assert.notEqual(await x.escrow.draw.staticCall(id), Z);
  const late = await x.open();
  await x.mine(300);
  await rejects(x.escrow.prove(late.id, DONE, ref(7), '0x' + '11'.repeat(64)), 'NoSeed');
  await x.escrow.draw(late.id); // grava bloco novo
  const list = await x.chosen(late.id);
  assert.equal(list.length, 7);
  await x.escrow.prove(late.id, DONE, ref(7), await x.proof(late.id, DONE, ref(7), 7, list));
});

test('v3: sem prova, o prazo encerra contra o mediador (PAY devolve em 3 min, RECEIVE paga o cliente em 3 h)', async () => {
  const x = await setup();
  const c0 = await x.bal(x.c);
  const pay = await x.open();
  const rec = await x.open({ kind: RECEIVE, advance: 20_000n });
  const m1 = await x.bal(x.m);
  await x.warp(60 + 170);
  await rejects(x.escrow.expire(pay.id), 'TooEarly');
  await x.warp(20);
  await x.escrow.expire(pay.id);
  assert.equal(await x.bal(x.c), c0 + 20_000n);
  await rejects(x.escrow.expire(rec.id), 'TooEarly');
  await x.warp(3 * 3600);
  await x.escrow.expire(rec.id);
  assert.equal(await x.bal(x.c), c0 + 1_000_000n - 5_000n - 20_000n);
  assert.equal(await x.bal(x.m), m1 + 20_000n);
  await rejects(x.escrow.expire(rec.id), 'WrongState');
});

test('v3: só quem perderia conclui por vontade própria e só quem ganharia desiste, inclusive durante a contestação', async () => {
  const x = await setup();
  const pay = await x.open();
  await rejects(x.escrow.connect(x.mediator).release(pay.id), 'NotAllowed');
  await rejects(x.escrow.connect(x.client).abort(pay.id), 'NotAllowed');
  await rejects(x.escrow.connect(x.stranger).release(pay.id), 'NotAllowed');
  const c0 = await x.bal(x.c);
  await x.escrow.connect(x.client).release(pay.id);
  assert.equal(await x.bal(x.c), c0 + 14_000n); // a recompensa volta: não houve prova
  await rejects(x.escrow.connect(x.client).release(pay.id), 'WrongState');
  const rec = await x.open({ kind: RECEIVE });
  await rejects(x.escrow.connect(x.client).release(rec.id), 'NotAllowed');
  await rejects(x.escrow.connect(x.mediator).abort(rec.id), 'NotAllowed');
  await x.escrow.connect(x.client).abort(rec.id);
  // Depois da prova o mediador não desiste mais (livraria cúmplices); o cliente ainda aceita.
  const p2 = await x.open();
  await x.escrow.prove(p2.id, DONE, ref(20), await x.proof(p2.id, DONE, ref(20), 6));
  await rejects(x.escrow.connect(x.mediator).abort(p2.id), 'WrongState');
  await x.escrow.connect(x.client).release(p2.id);
  assert.equal(await state(x.escrow, p2.id), S.Done);
  const r2 = await x.open({ kind: RECEIVE });
  await x.warp(61);
  await x.escrow.prove(r2.id, VOID, Z, await x.proof(r2.id, VOID, Z, 6));
  await rejects(x.escrow.connect(x.mediator).release(r2.id), 'WrongState');
  // Cliente contesta e depois retira: o depósito vai ao mediador.
  const bond = await x.escrow.bondOf(1_000_000n);
  await x.escrow.connect(x.client).challengeByClient(r2.id, await x.auth(x.wallets[2], bond, ethers.keccak256(coder.encode(['string', 'bytes32'], ['ZypayChallenge/3', r2.id]))));
  await rejects(x.escrow.connect(x.mediator).release(r2.id), 'WrongState');
  const m0 = await x.bal(x.m);
  await x.escrow.connect(x.client).abort(r2.id);
  assert.equal(await state(x.escrow, r2.id), S.Void);
  assert.equal(await x.bal(x.m), m0 + bond + 1_000_000n - 14_000n);
  assert.equal(await x.bal(x.E), await x.liabilities());
});

test('v3: carteira bloqueada pela Circle não trava nada: o valor fica guardado para saque (ZYP-012)', async () => {
  const x = await setup();
  await x.usdc.blacklist(FEE, true);
  await x.usdc.blacklist(x.m, true);
  const { id } = await x.open();
  await x.escrow.prove(id, DONE, ref(30), await x.proof(id, DONE, ref(30)));
  await x.warp(91);
  await x.escrow.finalize(id);
  assert.equal(await state(x.escrow, id), S.Done);
  assert.equal(await x.escrow.owed(x.m), 1_020_000n);
  await assert.rejects(x.escrow.withdrawFees());
  await assert.rejects(x.escrow.connect(x.mediator).claimOwed());
  await x.usdc.blacklist(FEE, false);
  await x.usdc.blacklist(x.m, false);
  await x.escrow.withdrawFees();
  const m0 = await x.bal(x.m);
  await x.escrow.connect(x.mediator).claimOwed();
  assert.equal(await x.bal(x.m), m0 + 1_020_000n);
  await x.usdc.blacklist(x.c, true);
  const rec = await x.open({ kind: RECEIVE, advance: 10_000n });
  await x.escrow.connect(x.mediator).release(rec.id);
  assert.equal(await x.escrow.owed(x.c), 1_000_000n - 5_000n - 20_000n);
  assert.equal(await x.bal(x.E), await x.liabilities());
});

test('v3: autorização do cliente só vale para os termos assinados, uma vez e dentro da validade', async () => {
  const x = await setup();
  const t = x.terms();
  const id = x.idOf(t);
  const a = await x.auth(x.wallets[2], 1_039_000n, id);
  await assert.rejects(x.escrow.connect(x.mediator).open(x.arr({ ...t, amount: 2_000_000n, fee: 10_000n }), a));
  await assert.rejects(x.escrow.connect(x.mediator).open(x.arr({ ...t, pix: Z.replace(/0$/, '1') }), a));
  await rejects(x.escrow.connect(x.stranger).open(x.arr(t), a), 'NotAllowed');
  await x.escrow.connect(x.mediator).open(x.arr(t), a);
  await rejects(x.escrow.connect(x.mediator).open(x.arr(t), a), 'WrongState');
  const t2 = x.terms();
  const late = await x.auth(x.wallets[2], 1_039_000n, x.idOf(t2), { validBefore: (await x.now()) + 5 });
  await x.warp(10);
  await assert.rejects(x.escrow.connect(x.mediator).open(x.arr(t2), late));
  const t3 = x.terms();
  await assert.rejects(x.escrow.connect(x.mediator).open(x.arr(t3), await x.auth(x.wallets[3], 1_039_000n, x.idOf(t3))));
});

test('v3: termos fora das regras são recusados', async () => {
  const x = await setup();
  for (const o of [{ fee: 4_999n }, { gas: 50_001n }, { reward: 100_001n }, { window: 29n }, { window: 301n },
    { cents: 0n }, { pix: Z }, { kind: 3 }, { client: x.m }, { amount: 0n }, { advance: 1n },
    { kind: RECEIVE, amount: 40_000n, fee: 5_000n, gas: 20_000n, reward: 15_000n }, { kind: RECEIVE, advance: 50_001n }])
    await rejects(x.open(o), 'Invalid');
});

test('v3: simulação aleatória (prova, contestação, punição, prazo, bloqueio) mantém o saldo igual ao devido', async () => {
  const x = await setup();
  let seed = 12345;
  const rnd = k => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
  const ids = [];
  for (let round = 0; round < 18; round++) {
    const kind = rnd(2) ? PAY : RECEIVE;
    const o = await x.open({ kind, advance: kind === RECEIVE ? 15_000n : 0n, amount: BigInt(100_000 + rnd(900_000)), fee: 5_000n });
    ids.push(o.id);
    const list = await x.chosen(o.id);
    const good = await x.alive(list);
    const verdict = kind === PAY ? DONE : VOID, rr = kind === PAY ? ref('sim' + round) : Z;
    if (kind === RECEIVE) await x.warp(61);
    let action = rnd(6);
    if (good.length < 6 && action < 4) action = 4;
    if (action === 0 && good.length === 7) {
      await x.escrow.prove(o.id, verdict, rr, await x.proof(o.id, verdict, rr, 7, good));
      if (rnd(2)) {
        await x.escrow.connect(x.client).challengeByClient(o.id, await x.auth(x.wallets[2], await x.escrow.bondOf(o.t.amount), ethers.keccak256(coder.encode(['string', 'bytes32'], ['ZypayChallenge/3', o.id]))));
        if (rnd(2)) { await x.warp(3601); await x.escrow.finalize(o.id); }
        else { const l2 = await x.alive(await x.chosen2(o.id)); const up = rnd(2) === 1; await x.escrow.resolve(o.id, up, await x.proof(o.id, up ? UPHOLD : REJECT, rr, l2.length, l2, FINAL)); }
      } else { await x.warp(91); await x.escrow.finalize(o.id); }
    } else if (action <= 1) { await x.escrow.prove(o.id, verdict, rr, await x.proof(o.id, verdict, rr, 5, good)); await x.warp(91); await x.escrow.finalize(o.id); }
    else if (action <= 3) {
      await x.escrow.prove(o.id, verdict, rr, await x.proof(o.id, verdict, rr, 5, good));
      const ch = good[5], pos = list.indexOf(ch);
      await x.escrow.challenge(o.id, pos, await x.sign(x.WK[ch], o.id, DISPUTE, verdict, rr));
      const l2 = await x.alive(await x.chosen2(o.id));
      const up = action === 2;
      await x.escrow.resolve(o.id, up, await x.proof(o.id, up ? UPHOLD : REJECT, rr, l2.length, l2, FINAL));
    } else if (action === 4) {
      const block = rnd(2) === 1;
      if (block) await x.usdc.blacklist(x.c, true);
      await x.warp(4 * 3600);
      await x.escrow.expire(o.id);
      if (block) await x.usdc.blacklist(x.c, false);
    }
    // action 5: fica aberta até o fim
    assert.equal(await x.bal(x.E), await x.liabilities(ids), `rodada ${round}`);
  }
  await x.warp(DAY);
  for (const id of ids) if (await state(x.escrow, id) === S.Open) await x.escrow.expire(id);
  assert.equal(await x.bal(x.E), await x.liabilities(ids));
  await x.escrow.withdrawFees();
  for (const s of [x.mediator, x.client, x.stranger, ...x.W]) if (await x.escrow.owed(await s.getAddress()) > 0n) await x.escrow.connect(s).claimOwed();
  assert.equal(await x.bal(x.E), await x.escrow.stakes());
});
