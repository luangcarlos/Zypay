// Testes do ZypayEscrowV2 numa EVM local (ganache). Uso: cd contracts && node build.mjs && node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ganache from 'ganache';
import { ethers } from 'ethers';

const art = n => JSON.parse(readFileSync(new URL(`../build/${n}.json`, import.meta.url)));
const FEE = '0x2994468a60f4843986bc0c7C604d2478aD7bDB46';
const H6 = 6 * 3600, H72 = 72 * 3600;
const A = { MarkPaid: 0, Release: 1, Cancel: 2, Dispute: 3 };
const S = { None: 0, Open: 1, Funded: 2, Paid: 3, Disputed: 4, Released: 5, Refunded: 6, Settled: 7 };
const iface = new ethers.Interface(art('ZypayEscrowV2').abi);

async function setup() {
  const keys = [1, 2, 3, 4, 5].map(i => ethers.zeroPadValue(ethers.toBeHex(i * 7919), 32));
  const g = ganache.provider({ logging: { quiet: true }, chain: { chainId: 1337, vmErrorsOnRPCResponse: true },
    wallet: { accounts: keys.map(secretKey => ({ secretKey, balance: ethers.toBeHex(ethers.parseEther('100')) })) } });
  const provider = new ethers.BrowserProvider(g);
  const signers = keys.map(k => new ethers.NonceManager(new ethers.Wallet(k, provider)));
  const [deployer, mediator, client, relayer, stranger] = signers;
  const wallets = keys.map(k => new ethers.Wallet(k));
  const tok = art('MockUSDC'), esc = art('ZypayEscrowV2');
  const usdc = await (await new ethers.ContractFactory(tok.abi, tok.bytecode, deployer).deploy()).waitForDeployment();
  const escrow = await (await new ethers.ContractFactory(esc.abi, esc.bytecode, deployer).deploy(await usdc.getAddress())).waitForDeployment();
  for (const s of [mediator, client, stranger]) {
    await usdc.mint(await s.getAddress(), 1_000_000_000n);
    await usdc.connect(s).approve(await escrow.getAddress(), ethers.MaxUint256);
  }
  const bal = async s => usdc.balanceOf(typeof s === 'string' ? s : await s.getAddress());
  const warp = async sec => { await provider.send('evm_increaseTime', [sec]); await provider.send('evm_mine', []); };
  const sign = async (signer, tid, action) => wallets[signers.indexOf(signer)].signMessage(ethers.getBytes(ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(['string', 'uint256', 'address', 'bytes32', 'uint8'],
      ['ZypayEscrow/1/act', 1337, await escrow.getAddress(), tid, action]))));
  const m = await mediator.getAddress(), c = await client.getAddress();
  // Receber PIX: mediador vende (seller), cliente recebe (buyer).
  const sell = async (salt, extra = {}) => {
    const p = { seller: m, buyer: c, amount: 1_000_000, fee: 5_000, bond: 200_000, advance: 0, payWindow: 1800, releaseWindow: H6, disputeWindow: H72, ...extra };
    await escrow.connect(mediator).open(salt, [p.seller, p.buyer, p.amount, p.fee, p.bond, p.advance, p.payWindow, p.releaseWindow, p.disputeWindow]);
    return escrow.tradeId(salt, p.seller, p.buyer);
  };
  // Pagar PIX: mediador compra (buyer), cliente paga em USDC (seller).
  const buy = async salt => {
    await escrow.connect(mediator).open(salt, [c, m, 995_000, 5_000, 200_000, 0, 1800, H6, H72]);
    const tid = await escrow.tradeId(salt, c, m);
    await escrow.connect(client).fund(tid);
    return tid;
  };
  return { escrow, usdc, provider, deployer, mediator, client, relayer, stranger, bal, warp, sign, sell, buy, m, c };
}
const state = async (escrow, i) => Number((await escrow.trades(i)).state);
const rejects = (p, name) => assert.rejects(p, e => {
  const data = e?.data && typeof e.data === 'string' ? e.data : (JSON.stringify(e, (k, v) => typeof v === 'bigint' ? String(v) : v).match(/0x[0-9a-f]{8}(?:[0-9a-f]{64})*(?=")/) || [])[0];
  const got = e?.revert?.name || (data && iface.parseError(data)?.name);
  assert.equal(got, name, e.shortMessage || e.message);
  return true;
});
const salt = s => ethers.id(s);

test('v2: ninguém de fora ocupa o identificador do mediador', async () => {
  const x = await setup();
  const s = await x.stranger.getAddress();
  // O intruso só consegue abrir negociações em que ele mesmo é seller ou buyer: outro identificador.
  await x.escrow.connect(x.stranger).open(salt('a'), [s, x.c, 1_000_000, 5_000, 0, 0, 1800, H6, H72]);
  const tid = await x.sell(salt('a'));
  assert.equal(await state(x.escrow, tid), S.Funded);
  assert.notEqual(tid, await x.escrow.tradeId(salt('a'), s, x.c));
});

test('v2: Receber PIX automático, PIX cai durante a contestação e o mediador libera sem multa', async () => {
  const x = await setup(), tid = await x.sell(salt('r1'));
  await rejects(x.escrow.connect(x.mediator).act.staticCall(tid, A.Dispute, '0x'), 'TooEarly');
  await x.warp(1801);
  const m0 = await x.bal(x.m), c0 = await x.bal(x.c), f0 = await x.bal(FEE);
  await x.escrow.connect(x.mediator).act(tid, A.Dispute, '0x');
  const t = await x.escrow.trades(tid);
  assert.equal(Number(t.state), S.Disputed);
  assert.equal(t.unpaid, true);
  assert.ok(Number(t.resolveBy) > 0);
  await x.escrow.connect(x.mediator).act(tid, A.Release, '0x');
  assert.equal(await state(x.escrow, tid), S.Released);
  assert.equal(await x.bal(x.c) - c0, 1_000_000n, 'cliente recebe o USDC');
  assert.equal(await x.bal(x.m) - m0, 200_000n, 'caução volta ao mediador');
  assert.equal(await x.bal(FEE) - f0, 5_000n);
});

test('v2: contestação vencida em 72 h devolve tudo a quem travou', async () => {
  const x = await setup(), tid = await x.sell(salt('r2'));
  const m0 = await x.bal(x.m);
  await x.warp(1801);
  await x.escrow.connect(x.mediator).act(tid, A.Dispute, '0x');
  await rejects(x.escrow.connect(x.stranger).expire.staticCall(tid), 'TooEarly');
  await x.warp(H72 + 1);
  await x.escrow.connect(x.stranger).expire(tid);
  assert.equal(await state(x.escrow, tid), S.Refunded);
  assert.equal(await x.bal(x.m) - m0, 1_205_000n, 'valor, comissão e caução de volta ao mediador');
  await rejects(x.escrow.connect(x.stranger).expire.staticCall(tid), 'WrongState');
});

test('v2: cliente desiste da contestação por assinatura retransmitida pelo mediador', async () => {
  const x = await setup(), tid = await x.sell(salt('r3'), { advance: 20_000 });
  const m0 = await x.bal(x.m);
  await x.warp(1801);
  await x.escrow.connect(x.mediator).act(tid, A.Dispute, '0x');
  await x.escrow.connect(x.mediator).act(tid, A.Cancel, await x.sign(x.client, tid, A.Cancel));
  assert.equal(await state(x.escrow, tid), S.Refunded);
  assert.equal(await x.bal(x.m) - m0, 1_185_000n, 'tudo menos o adiantamento de gás');
});

test('v2: cliente marcou pago e o mediador contestou; vencido o prazo, volta ao mediador', async () => {
  const x = await setup(), tid = await x.sell(salt('r4'));
  await x.escrow.connect(x.client).act(tid, A.MarkPaid, '0x');
  await x.escrow.connect(x.mediator).act(tid, A.Dispute, '0x');
  assert.equal((await x.escrow.trades(tid)).unpaid, false);
  const m0 = await x.bal(x.m);
  await x.warp(H72 + 1);
  await x.escrow.connect(x.relayer).expire(tid);
  assert.equal(await x.bal(x.m) - m0, 1_205_000n);
});

test('v2: mediador que contesta um pago do cliente e libera depois perde a caução', async () => {
  const x = await setup(), tid = await x.sell(salt('r5'));
  await x.escrow.connect(x.client).act(tid, A.MarkPaid, '0x');
  await x.escrow.connect(x.mediator).act(tid, A.Dispute, '0x');
  const c0 = await x.bal(x.c);
  await x.escrow.connect(x.mediator).act(tid, A.Release, '0x');
  assert.equal(await x.bal(x.c) - c0, 1_200_000n);
});

test('v2: Pagar PIX contestado e vencido: USDC ao cliente, caução ao mediador', async () => {
  const x = await setup(), tid = await x.buy(salt('p1'));
  await x.escrow.connect(x.mediator).act(tid, A.MarkPaid, '0x');
  await x.escrow.connect(x.client).act(tid, A.Dispute, '0x');
  const m0 = await x.bal(x.m), c0 = await x.bal(x.c);
  await x.warp(H72 + 1);
  await x.escrow.connect(x.stranger).expire(tid);
  assert.equal(await x.bal(x.c) - c0, 1_000_000n);
  assert.equal(await x.bal(x.m) - m0, 200_000n);
});

test('v2: limites do prazo de contestação e regras da v1 mantidas', async () => {
  const x = await setup();
  const open = w => x.escrow.connect(x.mediator).open.staticCall(salt('l'), [x.m, x.c, 1_000_000, 5_000, 200_000, 0, 1800, H6, w]);
  await rejects(open(3599), 'Invalid');
  await rejects(open(7 * 86400 + 1), 'Invalid');
  const tid = await x.buy(salt('l3'));
  // No Pagar PIX o mediador é o buyer: não contesta direto do Funded.
  await x.warp(1801);
  await rejects(x.escrow.connect(x.client).act.staticCall(tid, A.Dispute, '0x'), 'WrongState');
  await x.escrow.connect(x.stranger).reclaim(tid);
  assert.equal(await state(x.escrow, tid), S.Refunded);
  await rejects(x.escrow.connect(x.stranger).act.staticCall(tid, A.Release, '0x'), 'NotAllowed');
});
