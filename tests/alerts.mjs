// Política dos alertas automáticos do escrow (sugestões 5 e 7), sem rede.
import assert from 'node:assert/strict';
import { alertPolicy, accused } from '../payments/alerts.js';
const n = c => c.repeat(64), now = Date.now(), day = 86400000;
const mediator = n('a'), client = n('b');
const alert = (kind, reporter, other, trade, wallet, seen = now) => ({ record: { data: { kind, node: reporter, other, trade } }, wallet, seen });
const denied = i => alert('denied', n(String(i)), mediator, '0x' + String(i).repeat(64), '0xmed');
// Dois casos não bastam; três de clientes diferentes tiram o mediador do Receber PIX.
assert.equal(alertPolicy({ esAlerts: [denied(1), denied(2)] }).deniedNodes.size, 0);
let p = alertPolicy({ esAlerts: [denied(1), denied(2), denied(3)] });
assert.ok(p.deniedNodes.has(mediator) && p.deniedWallets.has('0xmed'));
// O mesmo cliente repetindo não conta mais de uma vez.
const same = [1, 2, 3].map(i => alert('denied', n('1'), mediator, '0x' + String(i).repeat(64), '0xmed'));
assert.equal(alertPolicy({ esAlerts: same }).deniedNodes.size, 0);
// Mediador com muitas negociações: 3 casos em 40 semanas-contraparte ficam abaixo de 1 para 4.
const audits = Array.from({ length: 40 }, (_, i) => ({ nodes: [mediator, n('c') + i], volume: 1, hash: 'h' + i, checked: now - i * 8 * day }));
assert.equal(alertPolicy({ esAlerts: [denied(1), denied(2), denied(3)], audits }).deniedNodes.size, 0);
// Autores com prova provisória e alertas com mais de 30 dias não contam.
assert.equal(alertPolicy({ esAlerts: [denied(1), denied(2), denied(3)] }, now, r => r !== n('3')).deniedNodes.size, 0);
assert.equal(alertPolicy({ esAlerts: [denied(1), denied(2), alert('denied', n('3'), mediator, '0x' + '3'.repeat(64), '0xmed', now - 31 * day)] }).deniedNodes.size, 0);
// MED: só mediador com 10 negociações auditadas tira o cliente do Receber PIX.
const med = alert('med', mediator, client, '0x' + 'd'.repeat(64), '0xcli');
assert.equal(alertPolicy({ esAlerts: [med] }).medNodes.size, 0);
p = alertPolicy({ esAlerts: [med], audits: audits.slice(0, 10) });
assert.ok(p.medNodes.has(client) && p.medWallets.has('0xcli'));
// O que a Celo precisa mostrar para cada tipo.
const S = { Released: 5, Refunded: 6 };
const trade = { sellerIsMediator: true, seller: '0xAA', buyer: '0xBB' };
assert.equal(accused('denied', { ...trade, state: 6, unpaid: true }, S), '0xaa');
assert.equal(accused('denied', { ...trade, state: 6, unpaid: false }, S), null);
assert.equal(accused('med', { ...trade, state: 5 }, S), '0xbb');
assert.equal(accused('med', { ...trade, sellerIsMediator: false, state: 5 }, S), null);
console.log('OK alertas automáticos: mediador que nega PIX e cliente com PIX devolvido');
