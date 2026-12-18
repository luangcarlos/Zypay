// Confere que payments/escrow.js (o código do app) conversa com o contrato real:
// calldata, assinaturas retransmitidas, leitura e conferência dos termos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ganache from 'ganache';
import { ethers } from 'ethers';
import * as E from '../../payments/escrow.js';

const art = n => JSON.parse(readFileSync(new URL(`../build/${n}.json`, import.meta.url)));

test('app: abre, retransmite "paguei" assinado pelo app, libera e lê o estado', async () => {
  const keys = [11, 12, 13, 14].map(i => ethers.zeroPadValue(ethers.toBeHex(i * 104729), 32));
  const g = ganache.provider({ logging: { quiet: true }, chain: { chainId: 1337, vmErrorsOnRPCResponse: true },
    wallet: { accounts: keys.map(secretKey => ({ secretKey, balance: ethers.toBeHex(ethers.parseEther('10')) })) } });
  const provider = new ethers.BrowserProvider(g);
  const [deployer, mediator, client, relayer] = keys.map(k => new ethers.NonceManager(new ethers.Wallet(k, provider)));
  const tok = art('MockUSDC'), esc = art('ZypayEscrow');
  const usdc = await (await new ethers.ContractFactory(tok.abi, tok.bytecode, deployer).deploy()).waitForDeployment();
  const escrow = await (await new ethers.ContractFactory(esc.abi, esc.bytecode, deployer).deploy(await usdc.getAddress())).waitForDeployment();
  const at = (await escrow.getAddress()).toLowerCase(), m = await mediator.getAddress(), c = await client.getAddress();
  const rpc = (method, ...params) => provider.send(method, params);
  const send = (s, data, to = at) => s.sendTransaction({ to, data }).then(tx => tx.wait());
  await usdc.mint(m, 10_000_000n);
  await send(mediator, E.calls.approve(at, 2n ** 256n - 1n), await usdc.getAddress());

  // Mesmo seletor e codificação do ethers.
  const iface = new ethers.Interface(esc.abi), id = E.tradeId('ab'.repeat(32));
  assert.equal(E.calls.act(id, 0, '0x' + '11'.repeat(65)), iface.encodeFunctionData('act', [id, 0, '0x' + '11'.repeat(65)]));
  assert.equal(E.calls.settle(id, 5, '0x' + '22'.repeat(65), '0x' + '33'.repeat(65)),
    iface.encodeFunctionData('settle', [id, 5, '0x' + '22'.repeat(65), '0x' + '33'.repeat(65)]));
  assert.equal(E.calls.open({ id, seller: m, buyer: c, amount: 1, fee: 1, bond: 0 }),
    iface.encodeFunctionData('open', [id, m, c, 1, 1, 0, 0, E.payWindow, E.releaseWindow]));
  assert.equal(ethers.hexlify(E.actionDigest(1337, at, id, 0)), await escrow.actionDigest(id, 0));
  assert.equal(ethers.hexlify(E.settleDigest(1337, at, id, 7)), await escrow.settleDigest(id, 7));

  const amount = 1_000_000;
  await send(mediator, E.calls.open({ id, seller: m, buyer: c, amount, fee: 5000, bond: E.minBond(amount), advance: E.gasAdvance }));
  const read = async () => E.decodeTrade(await rpc('eth_call', { to: at, data: E.calls.trades(id) }, 'latest'));
  const terms = { seller: m, buyer: c, amount, mediatorSells: true };
  assert.ok(E.checkLock(await read(), { ...terms, state: E.State.Funded }));
  assert.throws(() => E.checkLock({ ...terms, amount: 999 }, { ...terms, state: E.State.Funded }), /não corresponde/);
  // Caução menor que o mínimo é recusada pelo cliente.
  assert.throws(() => E.checkLock({ ...terms, seller: m.toLowerCase(), buyer: c.toLowerCase(), sellerIsMediator: true, fee: 5000,
    bond: 1, advance: 0, releaseWindow: E.releaseWindow, state: 2, payBy: 1e10 }, { ...terms, state: E.State.Funded }), /não corresponde/);

  const sig = await E.signAction(ethers.getBytes(keys[2]), 1337, at, id, E.Action.MarkPaid);
  await send(relayer, E.calls.act(id, E.Action.MarkPaid, sig));
  assert.equal((await read()).state, E.State.Paid);
  await send(mediator, E.calls.act(id, E.Action.Release));
  assert.equal((await read()).state, E.State.Released);
  assert.equal(await usdc.balanceOf(c), BigInt(amount));
  assert.equal(E.escrowActive(), false, 'sem contrato na rede principal o fluxo antigo continua');
});
