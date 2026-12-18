// Testes do ZypayEscrow numa EVM local (ganache). Uso: cd contracts && node build.mjs && node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ganache from 'ganache';
import { ethers } from 'ethers';

const art = n => JSON.parse(readFileSync(new URL(`../build/${n}.json`, import.meta.url)));
const FEE = '0x2994468a60f4843986bc0c7C604d2478aD7bDB46';
const MIN = 600, H6 = 6 * 3600;
const A = { MarkPaid: 0, Release: 1, Cancel: 2, Dispute: 3 };
const S = { None: 0, Open: 1, Funded: 2, Paid: 3, Disputed: 4, Released: 5, Refunded: 6, Settled: 7 };

async function setup() {
  const keys = [1, 2, 3, 4, 5].map(i => ethers.zeroPadValue(ethers.toBeHex(i * 7919), 32));
  const g = ganache.provider({ logging: { quiet: true }, chain: { chainId: 1337, vmErrorsOnRPCResponse: true },
    wallet: { accounts: keys.map(secretKey => ({ secretKey, balance: ethers.toBeHex(ethers.parseEther('100')) })) } });
  const provider = new ethers.BrowserProvider(g);
  const [deployer, mediator, client, relayer, stranger] = keys.map(k => new ethers.NonceManager(new ethers.Wallet(k, provider)));
  const wallets = keys.map(k => new ethers.Wallet(k));
  const tok = art('MockUSDC'), esc = art('ZypayEscrow');
  const usdc = await (await new ethers.ContractFactory(tok.abi, tok.bytecode, deployer).deploy()).waitForDeployment();
  const escrow = await (await new ethers.ContractFactory(esc.abi, esc.bytecode, deployer).deploy(await usdc.getAddress())).waitForDeployment();
  for (const s of [mediator, client]) {
    await usdc.mint(await s.getAddress(), 1_000_000_000n);
    await usdc.connect(s).approve(await escrow.getAddress(), ethers.MaxUint256);
  }
  const bal = async s => usdc.balanceOf(typeof s === 'string' ? s : await s.getAddress());
  const warp = async sec => { await provider.send('evm_increaseTime', [sec]); await provider.send('evm_mine', []); };
  // Assinatura EIP-191 de uma ação, como o app faz com a chave da carteira.
  const sign = async (signer, id, action) => wallets[[deployer, mediator, client, relayer, stranger].indexOf(signer)].signMessage(ethers.getBytes(ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(['string', 'uint256', 'address', 'bytes32', 'uint8'],
      ['ZypayEscrow/1/act', 1337, await escrow.getAddress(), id, action]))));
  const signSettle = async (signer, id, toSeller) => wallets[[deployer, mediator, client, relayer, stranger].indexOf(signer)].signMessage(ethers.getBytes(ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(['string', 'uint256', 'address', 'bytes32', 'uint256'],
      ['ZypayEscrow/1/settle', 1337, await escrow.getAddress(), id, toSeller]))));
  return { provider, deployer, mediator, client, relayer, stranger, usdc, escrow, bal, warp, sign, signSettle,
    m: await mediator.getAddress(), c: await client.getAddress() };
}
const id = s => ethers.id(s);
const iface = new ethers.Interface(art('ZypayEscrow').abi);
const state = async (escrow, i) => Number((await escrow.trades(i)).state);
const rejects = (p, name) => assert.rejects(p, e => {
  const data = e?.data && typeof e.data === 'string' ? e.data : (JSON.stringify(e, (k, v) => typeof v === 'bigint' ? String(v) : v).match(/0x[0-9a-f]{8}(?:[0-9a-f]{64})*(?=")/) || [])[0];
  const got = e?.revert?.name || (data && iface.parseError(data)?.name);
  assert.equal(got, name, e.shortMessage || e.message);
  return true;
});

// Receber PIX: o mediador vende USDC (seller = mediador), o cliente paga o PIX (buyer).
test('Receber PIX: trava, cliente marca pago por assinatura retransmitida, mediador libera', async () => {
  const x = await setup(), t = id('sell-1');
  const m0 = await x.bal(x.m);
  await x.escrow.connect(x.mediator).open(t, x.m, x.c, 1_000_000, 5_000, 200_000, 20_000, 1800, H6);
  assert.equal(await state(x.escrow, t), S.Funded);
  assert.equal(await x.bal(x.c), 1_000_000_000n + 20_000n, 'adiantamento de gás entregue');
  assert.equal(m0 - await x.bal(x.m), 1_205_000n);
  // Qualquer nó retransmite a assinatura do cliente.
  await x.escrow.connect(x.relayer).act(t, A.MarkPaid, await x.sign(x.client, t, A.MarkPaid));
  assert.equal(await state(x.escrow, t), S.Paid);
  await x.escrow.connect(x.mediator).act(t, A.Release, '0x');
  assert.equal(await state(x.escrow, t), S.Released);
  assert.equal(await x.bal(x.c), 1_001_000_000n);
  assert.equal(await x.bal(FEE), 5_000n);
  assert.equal(m0 - await x.bal(x.m), 1_005_000n, 'caução devolvida ao mediador');
  assert.equal(await x.bal(await x.escrow.getAddress()), 0n);
});

test('Receber PIX: mediador não libera nem contesta em 6 h, cliente leva USDC e caução', async () => {
  const x = await setup(), t = id('sell-2');
  await x.escrow.connect(x.mediator).open(t, x.m, x.c, 1_000_000, 5_000, 200_000, 0, 1800, H6);
  await x.escrow.connect(x.client).act(t, A.MarkPaid, '0x');
  await rejects(x.escrow.claim.staticCall(t), 'TooEarly');
  await x.warp(H6 + 1);
  // Depois do prazo o mediador não consegue mais contestar.
  await rejects(x.escrow.connect(x.mediator).act.staticCall(t, A.Dispute, '0x'), 'TooLate');
  await x.escrow.connect(x.stranger).claim(t);
  assert.equal(await x.bal(x.c), 1_001_200_000n);
  assert.equal(await x.bal(FEE), 5_000n);
});

test('Receber PIX: entrega atrasada também paga a caução ao cliente', async () => {
  const x = await setup(), t = id('sell-3');
  await x.escrow.connect(x.mediator).open(t, x.m, x.c, 1_000_000, 5_000, 200_000, 0, 1800, H6);
  await x.escrow.connect(x.client).act(t, A.MarkPaid, '0x');
  await x.warp(H6 + 1);
  await x.escrow.connect(x.mediator).act(t, A.Release, '0x');
  assert.equal(await x.bal(x.c), 1_001_200_000n);
});

test('Receber PIX: cliente não marca pago no prazo, mediador recupera tudo menos o adiantamento', async () => {
  const x = await setup(), t = id('sell-4');
  const m0 = await x.bal(x.m);
  await x.escrow.connect(x.mediator).open(t, x.m, x.c, 1_000_000, 5_000, 200_000, 20_000, 1800, H6);
  await rejects(x.escrow.reclaim.staticCall(t), 'TooEarly');
  await x.warp(1801);
  await rejects(x.escrow.connect(x.client).act.staticCall(t, A.MarkPaid, '0x'), 'TooLate');
  await x.escrow.reclaim(t);
  assert.equal(m0 - await x.bal(x.m), 20_000n);
  assert.equal(await state(x.escrow, t), S.Refunded);
});

test('Receber PIX: contestação trava até alguém ceder ou haver acordo assinado', async () => {
  const x = await setup(), t = id('sell-5');
  await x.escrow.connect(x.mediator).open(t, x.m, x.c, 1_000_000, 5_000, 200_000, 0, 1800, H6);
  await x.escrow.connect(x.client).act(t, A.MarkPaid, '0x');
  await x.escrow.connect(x.mediator).act(t, A.Dispute, '0x');
  await x.warp(30 * 86400);
  await rejects(x.escrow.claim.staticCall(t), 'WrongState');
  await rejects(x.escrow.reclaim.staticCall(t), 'WrongState');
  // Acordo: 1.205.000 travados, 205.000 ao mediador e 1.000.000 ao cliente.
  const bad = await x.signSettle(x.client, t, 1_205_000);
  await rejects(x.escrow.settle.staticCall(t, 205_000, await x.signSettle(x.mediator, t, 205_000), bad), 'NotAllowed');
  await x.escrow.connect(x.stranger).settle(t, 205_000, await x.signSettle(x.mediator, t, 205_000), await x.signSettle(x.client, t, 205_000));
  assert.equal(await state(x.escrow, t), S.Settled);
  assert.equal(await x.bal(x.c), 1_001_000_000n);
});

test('Receber PIX: cliente cede na contestação e o mediador recebe tudo de volta', async () => {
  const x = await setup(), t = id('sell-6');
  const m0 = await x.bal(x.m);
  await x.escrow.connect(x.mediator).open(t, x.m, x.c, 1_000_000, 5_000, 200_000, 0, 1800, H6);
  await x.escrow.connect(x.client).act(t, A.MarkPaid, '0x');
  await x.escrow.connect(x.mediator).act(t, A.Dispute, '0x');
  await x.escrow.connect(x.relayer).act(t, A.Cancel, await x.sign(x.client, t, A.Cancel));
  assert.equal(await x.bal(x.m), m0);
});

// Pagar PIX: o cliente vende USDC (seller), o mediador paga o PIX (buyer) e trava a caução.
test('Pagar PIX: caução, depósito do cliente, mediador marca pago e cliente libera', async () => {
  const x = await setup(), t = id('buy-1');
  const m0 = await x.bal(x.m), c0 = await x.bal(x.c);
  await rejects(x.escrow.connect(x.mediator).open.staticCall(t, x.c, x.m, 995_000, 5_000, 200_000, 1, 1800, H6), 'Invalid');
  await x.escrow.connect(x.mediator).open(t, x.c, x.m, 995_000, 5_000, 200_000, 0, 1800, H6);
  assert.equal(await state(x.escrow, t), S.Open);
  await rejects(x.escrow.connect(x.stranger).fund.staticCall(t), 'NotAllowed');
  await x.escrow.connect(x.client).fund(t);
  await x.escrow.connect(x.mediator).act(t, A.MarkPaid, '0x');
  await rejects(x.escrow.connect(x.mediator).act.staticCall(t, A.Release, '0x'), 'NotAllowed');
  await x.escrow.connect(x.client).act(t, A.Release, '0x');
  assert.equal(c0 - await x.bal(x.c), 1_000_000n);
  assert.equal(await x.bal(x.m) - m0, 995_000n);
  assert.equal(await x.bal(FEE), 5_000n);
});

test('Pagar PIX: mediador não paga no prazo, cliente recupera USDC e leva a caução', async () => {
  const x = await setup(), t = id('buy-2');
  const c0 = await x.bal(x.c);
  await x.escrow.connect(x.mediator).open(t, x.c, x.m, 995_000, 5_000, 200_000, 0, 1800, H6);
  await x.escrow.connect(x.client).fund(t);
  await x.warp(1801);
  await x.escrow.reclaim(t);
  assert.equal(await x.bal(x.c) - c0, 200_000n);
});

test('Pagar PIX: mediador desiste antes do prazo sem perder a caução; depois de marcar pago, perde', async () => {
  const x = await setup(), a = id('buy-3'), b = id('buy-4');
  const m0 = await x.bal(x.m), c0 = await x.bal(x.c);
  await x.escrow.connect(x.mediator).open(a, x.c, x.m, 995_000, 5_000, 200_000, 0, 1800, H6);
  await x.escrow.connect(x.client).fund(a);
  await x.escrow.connect(x.mediator).act(a, A.Cancel, '0x');
  assert.equal(await x.bal(x.m), m0);
  assert.equal(await x.bal(x.c), c0);
  await x.escrow.connect(x.mediator).open(b, x.c, x.m, 995_000, 5_000, 200_000, 0, 1800, H6);
  await x.escrow.connect(x.client).fund(b);
  await x.escrow.connect(x.mediator).act(b, A.MarkPaid, '0x');
  await x.escrow.connect(x.client).act(b, A.Dispute, '0x');
  await x.escrow.connect(x.mediator).act(b, A.Cancel, '0x');
  assert.equal(await x.bal(x.c) - c0, 200_000n);
});

test('Pagar PIX: cliente não libera nem contesta no prazo, mediador recebe', async () => {
  const x = await setup(), t = id('buy-5');
  const m0 = await x.bal(x.m);
  await x.escrow.connect(x.mediator).open(t, x.c, x.m, 995_000, 5_000, 200_000, 0, 1800, H6);
  await x.escrow.connect(x.client).fund(t);
  await x.escrow.connect(x.mediator).act(t, A.MarkPaid, '0x');
  await x.warp(H6 + 1);
  await x.escrow.claim(t);
  assert.equal(await x.bal(x.m) - m0, 995_000n);
});

test('Pagar PIX: mediador retira a oferta antes do depósito', async () => {
  const x = await setup(), t = id('buy-6');
  const m0 = await x.bal(x.m);
  await x.escrow.connect(x.mediator).open(t, x.c, x.m, 995_000, 5_000, 200_000, 0, 1800, H6);
  await x.escrow.connect(x.mediator).act(t, A.Cancel, '0x');
  assert.equal(await x.bal(x.m), m0);
  await rejects(x.escrow.connect(x.client).fund.staticCall(t), 'WrongState');
});

test('Regras gerais: sem administrador, comissão mínima, ids únicos, terceiros e assinatura de outra ordem', async () => {
  const x = await setup(), t = id('rules');
  const abi = art('ZypayEscrow').abi.filter(f => f.type === 'function').map(f => f.name).sort();
  assert.deepEqual(abi, ['FEE_BPS', 'FEE_WALLET', 'MAX_ADVANCE', 'MAX_WINDOW', 'MIN_WINDOW', 'act', 'actionDigest',
    'claim', 'fund', 'minFee', 'open', 'reclaim', 'settle', 'settleDigest', 'trades', 'usdc'].sort());
  assert.equal(await x.escrow.FEE_WALLET(), FEE);
  await rejects(x.escrow.connect(x.mediator).open.staticCall(t, x.m, x.c, 1_000_000, 4_999, 0, 0, 1800, H6), 'Invalid');
  await rejects(x.escrow.connect(x.stranger).open.staticCall(t, x.m, x.c, 1_000_000, 5_000, 0, 0, 1800, H6), 'NotAllowed');
  await rejects(x.escrow.connect(x.mediator).open.staticCall(t, x.m, x.c, 1_000_000, 5_000, 0, 0, 60, H6), 'Invalid');
  await x.escrow.connect(x.mediator).open(t, x.m, x.c, 1_000_000, 5_000, 0, 0, 1800, H6);
  await rejects(x.escrow.connect(x.mediator).open.staticCall(t, x.m, x.c, 1_000_000, 5_000, 0, 0, 1800, H6), 'WrongState');
  // Assinatura feita para outra ordem ou outra ação não vale.
  await rejects(x.escrow.act.staticCall(t, A.MarkPaid, await x.sign(x.client, id('outra'), A.MarkPaid)), 'NotAllowed');
  await rejects(x.escrow.act.staticCall(t, A.MarkPaid, await x.sign(x.client, t, A.Cancel)), 'NotAllowed');
  await rejects(x.escrow.connect(x.stranger).act.staticCall(t, A.Release, '0x'), 'NotAllowed');
  await rejects(x.escrow.connect(x.mediator).act.staticCall(t, A.MarkPaid, '0x'), 'NotAllowed');
  // Repetir uma assinatura já usada não faz nada novo.
  const sig = await x.sign(x.client, t, A.MarkPaid);
  await x.escrow.act(t, A.MarkPaid, sig);
  await rejects(x.escrow.act.staticCall(t, A.MarkPaid, sig), 'WrongState');
});
