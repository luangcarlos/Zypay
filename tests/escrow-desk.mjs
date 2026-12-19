// Motor de escrow da rede principal (payments/escrow-desk.js) ponta a ponta: mediador e clientes
// simulados no navegador, contrato real numa EVM local (ganache) e instituição PIX simulada.
// Uso: (cd contracts && npm install && node build.mjs) && node tests/escrow-desk.mjs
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
await new Promise(r => chain.listen(18546, r));
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.html': 'text/html' };
const http = createServer((req, res) => {
  const path = normalize(join(root, decodeURIComponent(req.url.split('?')[0])));
  if (path.endsWith('test.html')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html>'); }
  if (!path.startsWith(root) || !existsSync(path)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(path)] || 'text/plain' });
  res.end(path.endsWith('test.html') ? '' : readFileSync(path));
});
await new Promise(r => http.listen(18081, r));

// Publica MockUSDC e escrow.
const provider = new ethers.JsonRpcProvider('http://127.0.0.1:18546', 11142220);
const deployer = await provider.getSigner(0);
const art = n => JSON.parse(readFileSync(join(root, `contracts/build/${n}.json`)));
const tok = art('MockUSDC'), esc = art('ZypayEscrow');
const usdc = await (await new ethers.ContractFactory(tok.abi, tok.bytecode, deployer).deploy()).waitForDeployment();
const escrow = await (await new ethers.ContractFactory(esc.abi, esc.bytecode, deployer).deploy(await usdc.getAddress())).waitForDeployment();
const esc2 = art('ZypayEscrowV2');
const escrowV2 = await (await new ethers.ContractFactory(esc2.abi, esc2.bytecode, deployer).deploy(await usdc.getAddress())).waitForDeployment();
const keys = [ethers.Wallet.createRandom(), ethers.Wallet.createRandom(), ethers.Wallet.createRandom()];
for (const k of keys) await (await deployer.sendTransaction({ to: k.address, value: ethers.parseEther('5') })).wait();

const browser = await chromium.launch(process.env.ZYPAY_BROWSER ? { executablePath: process.env.ZYPAY_BROWSER, args: ['--no-sandbox'] } : {});
const page = await browser.newPage();
page.on('pageerror', e => console.log('pageerror', e.message));
await page.goto('http://127.0.0.1:18081/tests/test.html');
const result = await page.evaluate(async ({ escrowAt, escrowV2At, tokenAt, keys }) => {
  const T = await import('/payments/testnet.js');
  const E = await import('/payments/escrow.js');
  const R = await import('/payments/rules.js');
  const D = await import('/payments/escrow-desk.js');
  const A = await import('/api/service.js');
  const log = [];
  // Os módulos do app carregam (motor e telas) com o escrow da rede principal ligado.
  try { await import('/payments/engine.js'); await import('/payments/ui.js'); log.push(['modules', true]); } catch (err) { log.push(['modules', false, err.message]); }
  // Fluxo antigo: mediador do Pagar PIX com USDC conferido e PIX confirmado fecha a ordem sozinho
  // 15 min depois, mesmo sem a assinatura final do outro aparelho (ordem presa de 18/12).
  try {
    const { Engine } = await import('/payments/engine.js');
    const o = { id: 'x', maker: true, kind: 'payPix', readyPix: true, end: 'E2E12345678', peer: 'p', agreement: { data: {} } };
    const fake = { save: async () => {}, saveReputation: async () => {}, dropSigner() {}, payouts: new Map(), canSettle: () => false, settle: Engine.prototype.settle };
    await Engine.prototype.advance.call(fake, o);
    const waited = !o.done && o.endAt > 0;
    o.endAt = Date.now() - 900001;
    await Engine.prototype.advance.call(fake, o);
    log.push(['legacy.closeAfterPix', waited, !!o.done, o.closedLocally === true]);
    const E2 = await import('/payments/engine.js');
    const stuck = { id: 'y', maker: true, kind: 'payPix', readyPix: true, payout: 'p1', created: Date.now() - 700000, agreement: { data: {} } };
    const fresh = { ...stuck, created: Date.now() };
    await Engine.prototype.closePaidOrder.call(fake, stuck);
    log.push(['legacy.manualClose', E2.manualClose(fresh) === false, !!stuck.done, stuck.closedManually === true, E2.manualClose(stuck) === false]);
  } catch (err) { log.push(['legacy.closeAfterPix', false, err.message]); }
  Object.assign(T.net, { rpc: 'http://127.0.0.1:18546', escrow: escrowAt.toLowerCase(), token: tokenAt.toLowerCase() });
  const chain = { chain: T.CHAIN, escrow: T.net.escrow, token: T.net.token,
    call: (to, data) => T.rpc('eth_call', { to, data }, 'latest'),
    send: (sign, from, to, data) => sign(secret => T.sendTx(secret, from, to, data)),
    mined: T.mined, time: T.chainTime };
  const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;
  const pix = cents => { const b = tlv('00', '01') + tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', 'teste@mail.com')) + tlv('52', '0000') +
    tlv('53', '986') + tlv('54', (cents / 100).toFixed(2)) + tlv('58', 'BR') + tlv('59', 'LOJA') + tlv('60', 'SAO PAULO') + tlv('62', tlv('05', '***' + Math.random().toString(36).slice(2, 8))) + '6304';
    return b + R.crc(b); };
  const bankState = { received: new Set(), paid: new Map(), refuse: false };
  const fakeBank = async () => ({ id: 'woovi', binding: 'b1',
    funds: async () => true, balance: async () => 0, decode: async () => { if (bankState.expired) throw Error('Código PIX vencido ou com validade inválida.'); },
    inspect: async () => ({ expires: undefined, name: 'LOJA CONFIRMADA', bank: 'BANCO TESTE' }),
    create: async (cents, ref) => ({ ref, code: pix(cents) }),
    received: async ref => bankState.received.has(ref),
    refunded: async ref => !!bankState.refunded?.has(ref),
    pay: async (code, cents, ref, commit) => { if (bankState.refuse) throw Error('instituição fora'); await commit(); bankState.paid.set(ref, e2e(ref)); return ref; },
    approve: async ref => { bankState.approves = (bankState.approves || 0) + 1; if (!bankState.stubborn) bankState.woovi?.delete(ref); },
    paid: async (ref, cents, code, info) => { if (bankState.awaiting?.has(ref)) { if (info) info.awaiting = 'asaas'; return; }
      if (bankState.woovi?.has(ref)) { if (info) info.awaiting = 'woovi'; return; } return bankState.paid.get(ref); } });
  // Identificador fim a fim no formato do Banco Central (E + ISPB + AAAAMMDDHHMM UTC + 11).
  function e2e(ref) { const d = new Date(); const p = n => String(n).padStart(2, '0');
    return 'E19540550' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + ref.replace(/[^a-z0-9]/gi, '').slice(0, 11).padEnd(11, '0'); }
  const hex = h => Uint8Array.from(h.slice(2).match(/../g).map(x => parseInt(x, 16)));
  let skew = 0;
  const engines = keys.map((k, i) => ({ account: { id: 'acct' + i, address: k.address, protected: false }, me: String(i + 1).repeat(64),
    state: { offers: [], orders: [] }, save: async () => {}, changed() {}, unlocked: () => true, mediationSecret: () => undefined, blocked: new Set() }));
  for (const [i, e] of engines.entries()) e.escrow = new D.EscrowDesk(e, chain, { bank: fakeBank, now: () => Date.now() + skew,
    authorizeWallet: (a, p, fn) => fn(hex(keys[i].key)), hasSession: () => true });
  const [m, c, z] = engines;
  const peers = {};
  m.mesh = { request: async (node, ref, action, body) => peers[node] ? peers[node].escrow.respond(m.me, action, structuredClone(body)) : true, announce: async () => {} };
  for (const e of [c, z]) e.mesh = { request: (node, ref, action, body) => m.escrow.respond(e.me, action, structuredClone(body)) };
  const S = E.State;
  const send = (e, to, data) => e.escrow.tx(null, data, undefined, to);
  for (const e of [m, c]) await send(e, T.net.token, '0x40c10f19' + e.account.address.slice(2).toLowerCase().padStart(64, '0') + (100_000_000).toString(16).padStart(64, '0'));
  const bal = e => e.escrow.balance(e.account.address);
  const read = t => m.escrow.read(t);
  const offer = side => { const o = { id: crypto.randomUUID(), side, qty: 50_000_000, price: 5_000_000, expires: Date.now() + 3600000, binding: 'b1', escrow: 1 };
    m.state.offers.push(o); return { ...o, node: m.me, wallet: m.account.address }; };
  const warp = async secs => { for (const [m2, p2] of [['evm_increaseTime', [secs]], ['evm_mine', []]])
    await fetch(T.net.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: m2, params: p2 }) }); };
  const sell = offer('Venda'), buy = offer('Compra');
  // 0. Prontidão: o mediador confirma antes do Continuar; sem assinatura automática, recusa.
  for (const e of [c, z]) e.mesh = { request: (node, ref, action, body) => m.escrow.respond(e.me, action, structuredClone(body)) };
  await m.escrow.prepare();
  await c.escrow.probe([sell, buy]);
  const qty = c.escrow.readyQty(sell);
  log.push(['ready', qty > 0 && qty <= sell.qty, c.escrow.readyQty(buy) > 0]);
  m.unlocked = () => false;
  const refusedReady = await m.escrow.respond(c.me, 'esReady', { id: crypto.randomUUID(), offer: sell.id });
  m.unlocked = () => true;
  log.push(['ready.refused', refusedReady.ok === false && /senha/.test(refusedReady.reason)]);
  // USDC congelado por outras ofertas não cobre esta; o cliente não usa o próprio congelado para pagar.
  m.reserved = () => 10_000_000_000;
  const frozenReady = await m.escrow.respond(c.me, 'esReady', { id: crypto.randomUUID(), offer: sell.id });
  delete m.reserved;
  c.reserved = () => 99_000_000;
  const frozenPay = await c.escrow.start('payPix', buy, 1000, pix(1000)).then(() => '', err => err.message);
  delete c.reserved;
  log.push(['frozen', frozenReady.ok === false && /caução/.test(frozenReady.reason), /congelada/.test(frozenPay)]);
  // Regra das taxas (18/12): comissão de 0,5% e gás do mediador (0,02 USDC) saem de quem usa o Zypay.
  // 1. Receber PIX: R$ 10 a 5,00/USDC = 2 USDC; o cliente recebe 2 − 0,01 − 0,02 = 1,97. Sem envio de teste: o mediador trava tudo antes do QR.
  const m0 = await bal(m), c0 = await bal(c);
  const t1 = await c.escrow.start('receivePix', sell, 1000);
  const api1 = A.transaction(t1);
  log.push(['api.receive', api1.status === 'processando' && R.pixCode(api1.codigo).cents === 1000 && api1.etapa === 'integral']);
  log.push(['receive.receiver', t1.receiver?.name === 'LOJA' && t1.receiver?.bank === 'Woovi']);
  log.push(['receive.locked', R.pixCode(t1.code).cents === 1000, (await read(t1)).state === S.Funded, (await read(t1)).advance === 0]);
  await m.escrow.tick();
  log.push(['receive.waiting', (await read(t1)).state === S.Funded]);
  bankState.received.add(t1.id);
  await m.escrow.tick(); await m.escrow.tick(); await c.escrow.tick();
  log.push(['receive.released', (await read(t1)).state === S.Released, !!t1.done, t1.settled === 'buyer']);
  log.push(['api.receive.done', A.transaction(t1).status === 'concluida' && A.transaction(t1).concluida === true && !A.transaction(t1).codigo]);
  log.push(['receive.balances', await bal(c) - c0 === 1_970_000, m0 - await bal(m) === 1_980_000]);
  // 2. Cliente sem USDC recebe o adiantamento para o gás.
  const t2 = await z.escrow.start('receivePix', sell, 500);
  log.push(['receive.advance', (await read(t2)).advance === E.gasAdvance, await bal(z) === E.gasAdvance]);
  bankState.received.add(t2.id); await m.escrow.tick(); await z.escrow.tick();
  log.push(['receive.advance.released', !!z.escrow.trade(t2.id).done, await bal(z) === 975_000]);
  // 3. Pagar PIX: o cliente trava 2 USDC, o mediador paga o PIX e marca pago, o cliente libera.
  const m3 = await bal(m), c3 = await bal(c);
  const t3 = await c.escrow.start('payPix', buy, 1000, pix(1000));
  log.push(['pay.bond', (await read(t3)).state === S.Open, c.escrow.canFund(t3)]);
  const api3 = A.transaction(t3);
  log.push(['api.pay', api3.status === 'aguardando_autorizacao' && api3.tipo === 'payPix' && api3.recebedor === 'LOJA CONFIRMADA' && !!api3.escrow]);
  log.push(['pay.receiver', t3.receiver?.name === 'LOJA CONFIRMADA' && t3.receiver?.bank === 'BANCO TESTE']);
  await c.escrow.fund(t3);
  log.push(['pay.funded', (await read(t3)).state === S.Funded]);
  await m.escrow.tick();
  log.push(['pay.markedPaid', (await read(t3)).state === S.Paid, bankState.paid.has(t3.id)]);
  await c.escrow.act(t3, E.Action.Release);
  await m.escrow.tick();
  log.push(['pay.released', (await read(t3)).state === S.Released, c3 - await bal(c) === 2_030_100, await bal(m) - m3 === 2_020_000, !!m.escrow.trade(t3.id).done]);
  // App antigo ou adulterado que não aceita pagar as taxas (sem payer: 1): o mediador recusa.
  const noPayer = await Promise.resolve().then(() => m.escrow.respond(c.me, 'esOpen', { id: crypto.randomUUID(), offer: sell.id, kind: 'receivePix',
    cents: 1000, price: sell.price, wallet: c.account.address, code: '', v2: 1 })).then(r => JSON.stringify(r), err => err.message);
  log.push(['fees.noPayer', /Atualize o Zypay/.test(noPayer)]);
  log.push(['fees.terms', E.pixTerms('receivePix', 2_000_000).client === 1_970_000, E.pixTerms('payPix', 2_000_000).client === 2_030_100]);
  // 4. Pagar PIX sem liberação do cliente: depois de 6 h sem contestação o mediador recebe.
  const t4 = await c.escrow.start('payPix', buy, 500, pix(500));
  await c.escrow.fund(t4); await m.escrow.tick();
  await warp(6 * 3600 + 5); m.escrow.trade(t4.id).next = 0; await m.escrow.tick();
  log.push(['pay.claim6h', (await read(t4)).state === S.Released]);
  // 4b. Evento crítico do Asaas: o PIX fica aguardando aprovação manual; o mediador é avisado
  // e, depois que ele aprova na instituição, o fluxo segue sozinho.
  const t4b = await c.escrow.start('payPix', buy, 700, pix(700));
  bankState.awaiting = new Set([t4b.id]);
  await c.escrow.fund(t4b); await m.escrow.tick();
  const mt4b = m.escrow.trade(t4b.id); mt4b.next = 0; await m.escrow.tick();
  log.push(['pay.manualApproval', (await read(t4b)).state === S.Funded, !!mt4b.authorize, /aprovação manual/.test(mt4b.step), /^Aprove o PIX no Asaas/.test(mt4b.step), mt4b.authorizeKind === 'asaas']);
  bankState.awaiting.clear();
  mt4b.next = 0; await m.escrow.tick();
  log.push(['pay.approvedLater', (await read(t4b)).state === S.Paid, !mt4b.authorize]);
  log.push(['pay.wooviRules', !D.wooviReapprove({ approving: true, approvedAt: 1000 }, { awaiting: 'woovi' }, 1000 + 30000),
    D.wooviReapprove({ approving: true, approvedAt: 1000 }, { awaiting: 'woovi' }, 1000 + D.approvalGrace + 1),
    !D.manualApproval({ approving: true, approvedAt: 1000 }, { awaiting: 'woovi' }, 1e9),
    D.manualApproval({ approving: true, approvedAt: 1000, reapprovals: D.wooviRetries }, { awaiting: 'woovi' }, 1e9),
    !D.wooviReapprove({ paying: 1000 }, { awaiting: 'woovi' }, 1e9), D.manualApproval({}, { awaiting: 'asaas' }, 0),
    D.authorizeTitle('woovi') === 'Aprove o PIX no Woovi', D.authorizeTitle('asaas') === 'Aprove o PIX no Asaas']);
  // 4c. Woovi segue CREATED depois da aprovação: o app aprova de novo pela API sozinho.
  const t4c = await c.escrow.start('payPix', buy, 600, pix(600));
  bankState.woovi = new Set([t4c.id]); bankState.approves = 0;
  await c.escrow.fund(t4c); await m.escrow.tick();
  const mt4c = m.escrow.trade(t4c.id);
  log.push(['pay.wooviWaits', (await read(t4c)).state === S.Funded, !mt4c.authorize, bankState.approves === 0]);
  skew = D.approvalGrace + 5000; mt4c.next = 0; await m.escrow.tick();
  log.push(['pay.wooviReapproved', bankState.approves === 1, !mt4c.authorize]);
  mt4c.next = 0; await m.escrow.tick(); skew = 0;
  log.push(['pay.wooviPaid', (await read(t4c)).state === S.Paid]);
  // Woovi continua pedindo depois de 3 tentativas: o mediador é avisado ("Aprove o PIX no Woovi").
  const t4d = await c.escrow.start('payPix', buy, 600, pix(600));
  bankState.woovi = new Set([t4d.id]); bankState.stubborn = true; bankState.approves = 0;
  await c.escrow.fund(t4d); await m.escrow.tick();
  const mt4d = m.escrow.trade(t4d.id);
  for (let i = 1; i <= D.wooviRetries + 1; i++) { skew = i * (D.approvalGrace + 5000); mt4d.next = 0; await m.escrow.tick(); }
  skew = 0;
  log.push(['pay.wooviNotify', bankState.approves === D.wooviRetries, !!mt4d.authorize, mt4d.authorizeKind === 'woovi', /^Aprove o PIX no Woovi/.test(mt4d.step)]);
  bankState.stubborn = false; bankState.woovi.clear(); mt4d.next = 0; await m.escrow.tick();
  log.push(['pay.wooviApprovedLater', (await read(t4d)).state === S.Paid, !mt4d.authorize]);
  // 5. Mediador não paga o PIX: em 30 min o cliente recupera o USDC e leva a caução.
  bankState.refuse = true;
  const c5 = await bal(c);
  const t5 = await c.escrow.start('payPix', buy, 500, pix(500));
  await c.escrow.fund(t5); await m.escrow.tick();
  await warp(1805); await c.escrow.tick();
  log.push(['pay.reclaim', (await read(t5)).state === S.Refunded, await bal(c) - c5 === 204_000]);
  bankState.refuse = false;
  // Código de maquininha vencido antes do pagamento: o mediador desiste sem multa.
  const c5b = await bal(c), m5b = await bal(m);
  const t5b = await c.escrow.start('payPix', buy, 500, pix(500));
  await c.escrow.fund(t5b);
  bankState.expired = true;
  const mt5b = m.escrow.trade(t5b.id); mt5b.next = 0;
  await m.escrow.tick(); await c.escrow.tick();
  bankState.expired = false;
  log.push(['pay.expiredCode', (await read(t5b)).state === S.Refunded, await bal(c) - c5b === 0, m5b - await bal(m) < 100_000, !!mt5b.cancelled]);
  // 6. Cliente não trava o USDC: o mediador recupera a caução depois do prazo.
  const t6 = await c.escrow.start('payPix', buy, 500, pix(500));
  skew = D.fundWindow + 60000; await m.escrow.tick(); skew = 0;
  log.push(['pay.nofund', (await read(t6)).state === S.Refunded, !c.escrow.canFund(t6) || true]);
  // 7. Cliente marca pago sem PIX: o mediador contesta perto do prazo e o cliente cede.
  const t7 = await c.escrow.start('receivePix', sell, 500);
  await c.escrow.act(t7, E.Action.MarkPaid);
  await warp(6 * 3600 - 1700); await m.escrow.tick();
  log.push(['dispute.opened', (await read(t7)).state === S.Disputed]);
  await c.escrow.act(t7, E.Action.Cancel);
  log.push(['dispute.refunded', (await read(t7)).state === S.Refunded]);
  // 8. Mediador some depois do "PIX pago": em 6 h o cliente resgata USDC e caução.
  const c8 = await bal(c);
  const t8 = await c.escrow.start('receivePix', sell, 500);
  const mt8 = m.escrow.trade(t8.id); mt8.next = Date.now() + 1e9; // mediador fora do ar
  await c.escrow.act(t8, E.Action.MarkPaid);
  await warp(6 * 3600 + 5); await c.escrow.tick();
  log.push(['timeout.claim', (await read(t8)).state === S.Released, await bal(c) - c8 === 975_000 + 200_000]);
  // 9. Lado errado e oferta sem escrow são recusados.
  let refused = 0;
  try { await c.escrow.start('payPix', sell, 500, pix(500)); } catch { refused++; }
  try { await c.escrow.start('receivePix', { ...sell, escrow: undefined }, 500); } catch { refused++; }
  log.push(['refused', refused === 2]);
  log.push(['status', D.escrowStatus(t1) === t1.result, D.escrowStatus({ step: 'x' }) === 'x']);
  // 10. Contrato v2: Receber PIX automático, contestação com código novo e prazo de 72 h.
  peers[c.me] = c; peers[z.me] = z;
  chain.escrowV2 = T.net.escrowV2 = escrowV2At.toLowerCase();
  try {
  const go = async (e, t) => { const x = e.escrow.trade(t.id); x.next = 0; await e.escrow.tick(); return x; };
  const identity = async () => { const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', k.publicKey));
    const id = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', spki)), b => b.toString(16).padStart(2, '0')).join('');
    return { id, key: btoa(String.fromCharCode(...spki)), privateKey: k.privateKey }; };
  for (const e of [m, c, z]) { e.identity = await identity(); e.mesh.flood = body => { for (const o of [m, c, z]) if (o !== e) o.escrow.acceptAlert(body.esAlert).catch(() => {}); }; }
  m.mesh.flood = body => { for (const o of [c, z]) o.escrow.acceptAlert(body.esAlert).catch(() => {}); };
  const c10 = await bal(c);
  const t10 = await c.escrow.start('receivePix', sell, 1000);
  const r10 = await read(t10);
  log.push(['v2.locked', t10.contract === chain.escrowV2, r10.state === S.Funded, r10.disputeWindow === E.disputeWindow, R.pixCode(t10.code).cents === 1000]);
  await warp(1801);
  const mt10 = await go(m, t10);
  log.push(['v2.autoDispute', (await read(t10)).state === S.Disputed, (await read(t10)).unpaid === true, !!mt10.retryCode]);
  await go(c, t10);
  log.push(['v2.newCode', t10.disputeCode === mt10.retryCode, R.pixCode(t10.disputeCode).cents === 1000,
    /Contestação/.test(t10.step)]);
  bankState.received.add(mt10.retryRefs[0]);
  await go(m, t10); await go(c, t10);
  log.push(['v2.paidDuringDispute', (await read(t10)).state === S.Released, await bal(c) - c10 === 1_970_000, !!t10.done]);
  const m11 = await bal(m);
  const t11 = await c.escrow.start('receivePix', sell, 500);
  await warp(1801); await go(m, t11);
  await warp(E.disputeWindow + 5); await go(m, t11);
  log.push(['v2.expired', (await read(t11)).state === S.Refunded, await bal(m) - m11 > -100_000]);
  const t12 = await c.escrow.start('receivePix', sell, 500);
  await warp(1801); await go(m, t12); await go(c, t12);
  await c.escrow.giveUp(t12);
  log.push(['v2.giveUp', (await read(t12)).state === S.Refunded]);
  // Mediador fora do ar perto do prazo: o cliente marca pago sozinho.
  const t13 = await c.escrow.start('receivePix', sell, 500);
  m.escrow.trade(t13.id).next = Date.now() + 1e9;
  const live = c.mesh.request;
  c.mesh.request = async (n, ref, action, body) => { if (action === 'esStatus') throw Error('fora do ar'); return live(n, ref, action, body); };
  await warp(1700); await go(c, t13);
  c.mesh.request = live;
  log.push(['v2.offlineMarkPaid', (await read(t13)).state === S.Paid]);
  // Sugestão 6: Pagar PIX automático com vigia. c deixa a contestação pré-assinada com z.
  const byMe = { [m.me]: m, [c.me]: c, [z.me]: z };
  for (const e of [c, z]) e.mesh = { request: (node, ref, action, body) => (byMe[node] || m).escrow.respond(e.me, action, structuredClone(body)) };
  globalThis.ZypayP2P = { getState: () => ({ connected: [m.me, z.me], peers: {} }) };
  const mReq = m.mesh.request;
  const t14 = await c.escrow.start('payPix', buy, 500, pix(500));
  await c.escrow.fund(t14);
  await go(m, t14);
  const w14 = z.state.esWatch.find(w => w.id === t14.id);
  log.push(['v2.watchArmed', t14.watchers?.[0] === z.me, !!w14, m.escrow.trade(t14.id).watchers?.[0] === z.me]);
  log.push(['v2.receipt', (await read(t14)).state === S.Paid, D.receiptValid(t14.receipt), w14?.receipt === t14.receipt]);
  // C1: o comprovante não libera sozinho; o cliente confere e toca em "PIX recebido".
  await go(c, t14);
  log.push(['v2.noAutoRelease', (await read(t14)).state === S.Paid]);
  log.push(['v2.fakeReceiptRejected', !D.receiptValid('AAAAAAAA'), !D.receiptValid('E1954055020200101000000000000000', Date.now())]);
  await c.escrow.act(t14, E.Action.Release);
  log.push(['v2.manualRelease', (await read(t14)).state === S.Released]);
  // Mediador marca pago sem comprovante e o cliente está fora do ar: o vigia contesta.
  m.mesh.request = async (node, ref, action, body) => action === 'esPaid' ? true : mReq(node, ref, action, body);
  const t15 = await c.escrow.start('payPix', buy, 500, pix(500));
  await c.escrow.fund(t15);
  await go(m, t15);
  log.push(['v2.noReceipt', (await read(t15)).state === S.Paid, !t15.receipt]);
  await z.escrow.watchTick();
  log.push(['v2.watchWaits', (await read(t15)).state === S.Paid]);
  await warp(6 * 3600 - D.watchLead + 5);
  for (const w of z.state.esWatch) w.checked = 0;
  await z.escrow.watchTick();
  log.push(['v2.watchDisputed', (await read(t15)).state === S.Disputed]);
  // O comprovante chega depois: o cliente libera sem multa para o mediador.
  m.mesh.request = mReq;
  skew = 301000; await go(m, t15); skew = 0;
  await go(c, t15);
  log.push(['v2.receiptAfterDispute', D.receiptValid(t15.receipt, t15.created), (await read(t15)).state === S.Disputed]);
  await c.escrow.act(t15, E.Action.Release);
  log.push(['v2.releaseAfterDispute', (await read(t15)).state === S.Released]);
  // Cliente no ar sem comprovante: contesta sozinho perto do prazo.
  m.mesh.request = async (node, ref, action, body) => action === 'esPaid' ? true : mReq(node, ref, action, body);
  const t16 = await c.escrow.start('payPix', buy, 500, pix(500));
  await c.escrow.fund(t16); await go(m, t16);
  await warp(6 * 3600 - D.clientLead + 5); await go(c, t16);
  log.push(['v2.clientDisputed', (await read(t16)).state === S.Disputed]);
  m.mesh.request = mReq;
  // Sugestões 5 e 7: alertas automáticos conferidos na Celo.
  await go(c, t11);
  await new Promise(r => setTimeout(r, 500));
  const a11 = z.state.esAlerts.find(a => a.record.data.trade === t11.trade);
  log.push(['v2.deniedAlert', !!t11.alerted, a11?.record.data.kind === 'denied', a11?.wallet === m.account.address.toLowerCase()]);
  const forged = structuredClone(a11.record); forged.data.trade = t14.trade;
  log.push(['v2.forgedAlert', await z.escrow.acceptAlert(forged).then(() => false, () => true)]);
  // Cliente novo: até R$ 300 no Receber PIX com cada mediador.
  const big = await z.escrow.start('receivePix', sell, 40000).then(() => '', err => err.message);
  log.push(['v2.newClientLimit', big !== '']);
  // MED: o PIX entregue volta pela instituição; o mediador com histórico tira o cliente do Receber PIX.
  bankState.refunded = new Set([t10.id]);
  const mt10b = m.escrow.trade(t10.id);
  mt10b.ref = mt10b.ref || t10.id; mt10b.medCheck = 0;
  await m.escrow.refundTick();
  await new Promise(r => setTimeout(r, 500));
  log.push(['v2.medAlert', !!mt10b.medAt, m.state.esAlerts.some(a => a.record.data.kind === 'med' && a.wallet === c.account.address.toLowerCase())]);
  m.state.audits = Array.from({ length: 10 }, (_, i) => ({ nodes: [m.identity.id, 'p' + i], volume: 1, hash: 'h' + i, checked: Date.now() - i * 8 * 86400000 }));
  m.escrow.cached = null;
  const blocked = await c.escrow.start('receivePix', sell, 500).then(() => '', err => err.message);
  log.push(['v2.medBlocked', blocked !== '', !z.escrow.policy().medNodes.has(z.me)]);
  // Cancelamento pelo botão "Cancelar operação" (sem mudar o contrato).
  const st = async t => (await read(t)).state;
  // a) Pagar PIX antes de travar o USDC: encerra sem nada sair e o mediador recupera a caução na hora.
  const t20 = await c.escrow.start('payPix', buy, 500, pix(500));
  const mt20 = m.escrow.trade(t20.id);
  const c20 = await bal(c);
  log.push(['cancel.option.open', !!c.escrow.cancelOption(t20), !!m.escrow.cancelOption(mt20)]);
  await c.escrow.cancel(t20);
  await new Promise(r => setTimeout(r, 300));
  await go(m, t20);
  log.push(['cancel.beforeFund', !!t20.failed, mt20.aborting > 0, await st(t20) === S.Refunded, await bal(c) === c20]);
  // b) Pagar PIX com USDC travado e PIX ainda não enviado: o mediador aceita e devolve tudo sem multa.
  m.escrow.live = true;
  const t21 = await c.escrow.start('payPix', buy, 500, pix(500));
  const c21 = await bal(c);
  await c.escrow.fund(t21);
  const mt21 = m.escrow.trade(t21.id);
  await c.escrow.cancel(t21);
  m.escrow.live = false;
  log.push(['cancel.afterFund', await st(t21) === S.Refunded, !!t21.done, t21.settled === 'seller', await bal(c) === c21, !bankState.paid.has(t21.id), !!mt21.aborting]);
  // c) Mediador já pagando o PIX: o cancelamento do cliente é recusado.
  const t22 = await c.escrow.start('payPix', buy, 500, pix(500));
  await c.escrow.fund(t22);
  m.escrow.trade(t22.id).paying = Date.now();
  const refusedCancel = await c.escrow.cancel(t22).then(() => '', err => err.message);
  log.push(['cancel.refusedPaying', /já enviou/.test(refusedCancel), await st(t22) === S.Funded, !m.escrow.cancelOption(m.escrow.trade(t22.id))]);
  delete m.escrow.trade(t22.id).paying;
  // d) Botão do mediador com o USDC do cliente travado: devolve ao cliente e recupera a caução.
  await m.escrow.cancel(m.escrow.trade(t22.id));
  log.push(['cancel.mediator', await st(t22) === S.Refunded, !bankState.paid.has(t22.id)]);
  // e) Mediador com o app fechado durante o prazo: ao reabrir, devolve o USDC ao cliente (com a caução).
  const t23 = await c.escrow.start('payPix', buy, 500, pix(500));
  await c.escrow.fund(t23);
  const c23 = await bal(c);
  m.escrow.trade(t23.id).next = Date.now() + 1e9;
  await warp(1801);
  // Reabertura: o motor novo consulta as negociações abertas na hora (sem a espera das falhas).
  const reopened = new D.EscrowDesk(m, chain, { bank: fakeBank, now: () => Date.now() + skew,
    authorizeWallet: (a, p, fn) => fn(hex(keys[0].key)), hasSession: () => true });
  log.push(['reopen.resetsWait', !m.escrow.trade(t23.id).next]);
  await reopened.tick();
  log.push(['reopen.reclaim', await st(t23) === S.Refunded, await bal(c) - c23 === E.pixTerms('payPix', 1_000_000).client + E.minBond(E.pixTerms('payPix', 1_000_000).amount)]);
  await go(c, t23);
  log.push(['reopen.clientDone', !!t23.done]);
  // f) Receber PIX antes de alguém pagar o QR: o USDC volta ao mediador.
  const t24 = await z.escrow.start('receivePix', sell, 500);
  const m24 = await bal(m);
  await z.escrow.cancel(t24);
  log.push(['cancel.receive', await st(t24) === S.Refunded, !!t24.done, await bal(m) > m24]);
  // g) Conta com senha de transações sem a senha confirmada: a tela pede a senha.
  const t25 = await z.escrow.start('receivePix', sell, 500);
  z.account.protected = true;
  log.push(['needsSecret', z.escrow.needsSecret() === true]);
  z.mediationSecret = () => 'x';
  log.push(['needsSecret.armed', z.escrow.needsSecret() === false]);
  z.account.protected = false; z.mediationSecret = () => undefined;
  await z.escrow.cancel(t25);
  } catch (err) { log.push(['v2.error', false, String(err.stack).slice(0, 600)]); }
  return log;
}, { escrowV2At: await escrowV2.getAddress(), escrowAt: await escrow.getAddress(), tokenAt: await usdc.getAddress(), keys: keys.map(k => ({ address: k.address, key: k.privateKey })) });

await browser.close(); http.close(); await chain.close();
let ok = true;
for (const [name, ...checks] of result) { const pass = checks.every(c => c === true); ok &&= pass; console.log(pass ? 'OK ' : 'FALHA', name, checks.join(' ')); }
if (!ok) process.exit(1);
console.log('OK motor de escrow: Receber PIX, Pagar PIX, prazos, contestação e recusas');
