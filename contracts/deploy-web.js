// Publica MockUSDC + ZypayEscrow numa testnet direto do navegador, sem Node e sem servidor.
// Usa as mesmas bibliotecas de assinatura do app (auth/vendor). Transação EIP-1559 (tipo 2), gás em CELO de teste.
import { getPublicKey, signAsync, utils } from '../auth/vendor/secp256k1/index.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';
import { hexToBytes, bytesToHex } from '../auth/vendor/hashes/utils.js';

const allowedChains = { 11142220: 'Celo Sepolia', 1337: 'EVM local de teste' };
const $ = id => document.getElementById(id);
const log = s => { $('log').textContent += s + '\n'; };
const store = 'zypay-testnet-deployer';

function wallet() {
  let hex = localStorage.getItem(store);
  if (!/^[0-9a-f]{64}$/.test(hex || '')) { hex = bytesToHex(utils.randomSecretKey ? utils.randomSecretKey() : utils.randomPrivateKey()); localStorage.setItem(store, hex); }
  const secret = hexToBytes(hex);
  const address = '0x' + bytesToHex(keccak_256(getPublicKey(secret, false).subarray(1)).slice(-20));
  return { secret, address };
}

async function rpc(method, ...params) {
  const r = await fetch($('rpc').value.trim(), { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }) });
  const j = await r.json();
  if (j.error) throw Error(method + ': ' + (j.error.message || JSON.stringify(j.error)));
  return j.result;
}

const num = n => { if (n === 0n) return new Uint8Array(); const s = n.toString(16); return hexToBytes(s.length % 2 ? '0' + s : s); };
const join = parts => Uint8Array.from(parts.flatMap(p => Array.from(p)));
function rlp(v) {
  const list = Array.isArray(v);
  const b = list ? join(v.map(rlp)) : typeof v === 'bigint' ? num(v) : v instanceof Uint8Array ? v : hexToBytes(v.replace(/^0x/, ''));
  if (!list && b.length === 1 && b[0] < 128) return b;
  const p = list ? 192 : 128;
  if (b.length < 56) return join([[p + b.length], b]);
  const l = num(BigInt(b.length));
  return join([[p + 55 + l.length], l, b]);
}
const createAddress = (from, nonce) => '0x' + bytesToHex(keccak_256(rlp([from, nonce])).slice(-20));

async function send(w, chain, data) {
  const [nonce, tip, base] = await Promise.all([rpc('eth_getTransactionCount', w.address, 'pending'),
    rpc('eth_maxPriorityFeePerGas').catch(() => '0x3b9aca00'), rpc('eth_gasPrice')]).then(v => v.map(BigInt));
  const gas = BigInt(await rpc('eth_estimateGas', { from: w.address, data })) * 13n / 10n;
  const maxFee = base * 2n + tip;
  const fields = [chain, nonce, tip, maxFee, gas, new Uint8Array(), 0n, data, []];
  const sig = await signAsync(keccak_256(join([[2], rlp(fields)])), w.secret, { format: 'recovered', prehash: false });
  const raw = '0x' + bytesToHex(join([[2], rlp([...fields, BigInt(sig[0]), BigInt('0x' + bytesToHex(sig.slice(1, 33))), BigInt('0x' + bytesToHex(sig.slice(33)))])]));
  const hash = await rpc('eth_sendRawTransaction', raw);
  log('Transação enviada: ' + hash);
  for (let i = 0; i < 120; i++) {
    const r = await rpc('eth_getTransactionReceipt', hash);
    if (r) {
      if (r.status !== '0x1') throw Error('Transação revertida: ' + hash);
      const at = (r.contractAddress || createAddress(w.address, nonce)).toLowerCase();
      // O RPC público distribui as chamadas entre servidores; um deles pode ainda não ter o bloco.
      for (let k = 0; k < 20; k++) {
        const code = await rpc('eth_getCode', at, 'latest').catch(() => '0x');
        if (code.length > 2) return { hash, at };
        await new Promise(r => setTimeout(r, 3000));
      }
      throw Error('Contrato sem código em ' + at + ' depois de 1 minuto');
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  throw Error('Sem confirmação em 4 minutos: ' + hash);
}

const build = async n => (await fetch(`build/${n}.json`, { cache: 'no-store' })).json();
const w = wallet();
$('address').textContent = w.address;

async function refresh() {
  try {
    const chain = Number(await rpc('eth_chainId'));
    if (!allowedChains[chain]) throw Error('Rede ' + chain + ' não é testnet permitida.');
    const bal = BigInt(await rpc('eth_getBalance', w.address, 'latest'));
    $('balance').textContent = (Number(bal / 10n ** 12n) / 1e6).toLocaleString('pt-BR') + ' CELO (' + allowedChains[chain] + ')';
    $('deploy').disabled = bal === 0n;
  } catch (e) { $('balance').textContent = 'erro: ' + e.message; }
}

$('refresh').onclick = refresh;
$('forget').onclick = () => { if (confirm('Apagar a carteira descartável? O CELO de teste nela será perdido.')) { localStorage.removeItem(store); location.reload(); } };
$('deploy').onclick = async () => {
  $('deploy').disabled = true;
  try {
    const chain = BigInt(await rpc('eth_chainId'));
    if (!allowedChains[Number(chain)]) throw Error('Só testnet.');
    const [tok, esc] = await Promise.all([build('MockUSDC'), build('ZypayEscrow')]);
    log('Publicando MockUSDC…');
    const usdc = await send(w, chain, tok.bytecode);
    log('MockUSDC: ' + usdc.at);
    log('Publicando ZypayEscrow…');
    const escrow = await send(w, chain, esc.bytecode + usdc.at.slice(2).padStart(64, '0'));
    log('ZypayEscrow: ' + escrow.at);
    log('\nCopie e envie para o Claude:\n' + JSON.stringify({ chain: Number(chain), mockUSDC: usdc.at, escrow: escrow.at, txs: [usdc.hash, escrow.hash] }));
    document.body.dataset.done = escrow.at;
  } catch (e) { log('ERRO: ' + e.message); $('deploy').disabled = false; }
};
refresh();
