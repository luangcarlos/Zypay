// Escrow de teste ponta a ponta: dois aparelhos simulados no navegador, contrato real numa
// EVM local (ganache, chain 11142220) e instituição PIX simulada.
// Uso: (cd contracts && npm install && node build.mjs) && node tests/testnet-escrow.mjs
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(join(root, 'contracts/package.json'));
const ganache = require('ganache');
const { ethers } = require('ethers');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

const chain = ganache.server({ logging: { quiet: true }, chain: { chainId: 11142220, vmErrorsOnRPCResponse: true }, wallet: { totalAccounts: 1 } });
await new Promise(r => chain.listen(18545, r));
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html' };
const http = createServer((req, res) => {
  const path = normalize(join(root, decodeURIComponent(req.url.split('?')[0])));
  if (path.endsWith('test.html')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html>'); }
  if (!path.startsWith(root) || !existsSync(path)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(path)] || 'text/plain' });
  res.end(path.endsWith('test.html') ? '' : readFileSync(path));
});
await new Promise(r => http.listen(18080, r));

// Publica MockUSDC e escrow.
const provider = new ethers.JsonRpcProvider('http://127.0.0.1:18545', 11142220);
const deployer = await provider.getSigner(0);
const art = n => JSON.parse(readFileSync(join(root, `contracts/build/${n}.json`)));
const tok = art('MockUSDC'), esc = art('ZypayEscrow');
const usdc = await (await new ethers.ContractFactory(tok.abi, tok.bytecode, deployer).deploy()).waitForDeployment();
const escrow = await (await new ethers.ContractFactory(esc.abi, esc.bytecode, deployer).deploy(await usdc.getAddress())).waitForDeployment();
const keys = [ethers.Wallet.createRandom(), ethers.Wallet.createRandom()];
for (const k of keys) await (await deployer.sendTransaction({ to: k.address, value: ethers.parseEther('5') })).wait();

const browser = await chromium.launch(process.env.ZYPAY_BROWSER ? { executablePath: process.env.ZYPAY_BROWSER, args: ['--no-sandbox'] } : {});
const page = await browser.newPage();
page.on('pageerror', e => console.log('pageerror', e.message));
await page.goto('http://127.0.0.1:18080/tests/test.html');
const result = await page.evaluate(async ({ escrowAt, tokenAt, keys }) => {
  const T = await import('/payments/testnet.js');
  const E = await import('/payments/escrow.js');
  const R = await import('/payments/rules.js');
  Object.assign(T.net, { rpc: 'http://127.0.0.1:18545', escrow: escrowAt.toLowerCase(), token: tokenAt.toLowerCase() });
  const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;
  const pix = cents => { const b = tlv('00', '01') + tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', 'teste@mail.com')) + tlv('52', '0000') +
    tlv('53', '986') + tlv('54', (cents / 100).toFixed(2)) + tlv('58', 'BR') + tlv('59', 'LOJA') + tlv('60', 'SAO PAULO') + tlv('62', tlv('05', '***')) + '6304';
    return b + R.crc(b); };
  const bankState = { received: new Set(), paid: new Map() };
  const fakeBank = async () => ({ id: 'woovi', binding: 'b1',
    funds: async () => true, decode: async () => undefined,
    create: async (cents, ref) => ({ ref, code: pix(cents) }),
    received: async ref => bankState.received.has(ref),
    pay: async (code, cents, ref) => { bankState.paid.set(ref, 'E2E' + ref.slice(0, 8)); return ref; },
    paid: async ref => bankState.paid.get(ref) });
  const hex = h => Uint8Array.from(h.slice(2).match(/../g).map(x => parseInt(x, 16)));
  const engines = keys.map((k, i) => ({ account: { id: 'acct' + i, address: k.address, protected: false }, me: String(i + 1).repeat(64),
    unlocked: () => true, mediationSecret: () => undefined,
    testnetDeps: { bank: fakeBank, authorizeWallet: (a, p, fn) => fn(hex(k.key)) } }));
  const [m, c] = engines;
  for (const e of engines) { localStorage.removeItem('zypay-testnet:' + e.account.id); e.testnet = new T.Testnet(e); }
  m.mesh = { request: async () => true };
  c.mesh = { request: (node, ref, action, body) => m.testnet.respond(c.me, action, structuredClone(body)) };
  const log = [];
  const S = E.State;
  // Saldos de teste.
  await m.testnet.mint(); await c.testnet.mint();
  const bal = async e => Number(await T.tokenBalance(e.account.address));
  const m0 = await bal(m), c0 = await bal(c);
  // 1. Receber PIX: oferta de venda, R$ 10 a 5,00/USDC = 2 USDC.
  const sellCode = await m.testnet.createOffer('Venda', 50_000_000, 5_000_000);
  const t1 = await c.testnet.start('receivePix', sellCode, 1000);
  log.push(['receive.locked', t1.code && R.pixCode(t1.code).cents === 1000, (await T.readTrade(t1.trade)).state === S.Funded]);
  await m.testnet.tick(); // sem PIX ainda
  log.push(['receive.waiting', (await T.readTrade(t1.trade)).state === S.Funded]);
  bankState.received.add(t1.id);
  await m.testnet.tick(); await m.testnet.tick(); await c.testnet.tick();
  log.push(['receive.released', (await T.readTrade(t1.trade)).state === S.Released, c.testnet.trade(t1.id).final === S.Released]);
  log.push(['receive.balances', await bal(c) - c0 === 2_000_000, m0 - await bal(m) === 2_010_000]);
  // 2. Pagar PIX: oferta de compra, R$ 10 a 5,00 = 2 USDC brutos (1,99 ao mediador + 0,01 de comissão).
  const buyCode = await m.testnet.createOffer('Compra', 50_000_000, 5_000_000);
  const m1 = await bal(m), c1 = await bal(c);
  const t2 = await c.testnet.start('payPix', buyCode, 1000, pix(1000));
  log.push(['pay.funded', (await T.readTrade(t2.trade)).state === S.Funded]);
  await m.testnet.tick(); // paga o PIX e marca pago
  log.push(['pay.markedPaid', (await T.readTrade(t2.trade)).state === S.Paid, bankState.paid.has(t2.id)]);
  await c.testnet.act(t2.id, E.Action.Release);
  await m.testnet.tick(); await c.testnet.tick();
  log.push(['pay.released', (await T.readTrade(t2.trade)).state === S.Released, c1 - await bal(c) === 2_000_000, await bal(m) - m1 === 1_990_000]);
  // 3. Receber PIX com contestação: cliente marca pago sem PIX, mediador contesta e cliente cede.
  const t3 = await c.testnet.start('receivePix', sellCode, 500);
  await c.testnet.act(t3.id, E.Action.MarkPaid);
  log.push(['dispute.paid', (await T.readTrade(t3.trade)).state === S.Paid]);
  await m.testnet.tx(T.net.escrow, E.calls.act(t3.trade, E.Action.Dispute));
  await c.testnet.act(t3.id, E.Action.Cancel);
  log.push(['dispute.refunded', (await T.readTrade(t3.trade)).state === S.Refunded]);
  // 4. Código de mediador trocado: venda usado para pagar é recusado.
  let refused = false; try { await c.testnet.start('payPix', sellCode, 500, pix(500)); } catch { refused = true; }
  log.push(['wrong-side.refused', refused]);
  const warp = async secs => { for (const [m2, p2] of [['evm_increaseTime', [secs]], ['evm_mine', []]])
    await fetch(T.net.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: m2, params: p2 }) }); };
  // 5. Mediador some depois do "PIX pago": em 6 h o cliente resgata USDC e caução sozinho.
  const c5 = await bal(c);
  const t5 = await c.testnet.start('receivePix', sellCode, 500);
  await c.testnet.act(t5.id, E.Action.MarkPaid);
  await warp(6 * 3600 + 5);
  await c.testnet.tick();
  log.push(['timeout.claim', (await T.readTrade(t5.trade)).state === S.Released, await bal(c) - c5 === 1_000_000 + 200_000]);
  // 6. Pagar PIX sem o mediador pagar: em 30 min o cliente recupera o USDC e leva a caução.
  const c6 = await bal(c);
  const t6 = await c.testnet.start('payPix', buyCode, 500, pix(500));
  await warp(1805);
  await c.testnet.tick();
  log.push(['timeout.reclaim', (await T.readTrade(t6.trade)).state === S.Refunded, await bal(c) - c6 === 199_000 + 1_000]);
  return log;
}, { escrowAt: await escrow.getAddress(), tokenAt: await usdc.getAddress(), keys: keys.map(k => ({ address: k.address, key: k.privateKey })) });

await browser.close(); http.close(); await chain.close();
let ok = true;
for (const [name, ...checks] of result) { const pass = checks.every(Boolean); ok &&= pass; console.log(pass ? 'OK ' : 'FALHA', name, checks.join(' ')); }
if (!ok) process.exit(1);
console.log('OK escrow de teste: Receber PIX, Pagar PIX, contestação e código trocado');
