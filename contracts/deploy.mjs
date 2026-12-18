// Publica o ZypayEscrow. NÃO é executado pelo app nem automaticamente.
//   ZYPAY_DEPLOY_KEY=0x... node deploy.mjs sepolia [--send]   (gás em CELO de teste; publica também um MockUSDC)
//   ZYPAY_DEPLOY_KEY=0x... node deploy.mjs mainnet [--send]   (gás pago em USDC pelo adaptador da Celo, CIP-64)
// Sem --send só mostra o custo estimado. Depois de publicar, coloque o endereço em
// payments/escrow.js (deployments) e assine a distribuição (tools/sign-release.mjs).
import { readFileSync } from 'node:fs';
import { ethers } from 'ethers';
import { signAsync } from '../auth/vendor/secp256k1/index.js';
import { keccak_256 } from '../auth/vendor/hashes/sha3.js';

const nets = {
  sepolia: { chain: 11142220n, rpc: 'https://forno.celo-sepolia.celo-testnet.org' },
  mainnet: { chain: 42220n, rpc: 'https://forno.celo.org',
    usdc: '0xcebA9300f2b948710d2653dD7B07f33A8B32118C', adapter: '0x2F25deB3848C207fc8E0c34035B3Ba7fC157602B' },
};
const [name, flag] = process.argv.slice(2), net = nets[name];
if (!net || !process.env.ZYPAY_DEPLOY_KEY) { console.error('Uso: ZYPAY_DEPLOY_KEY=0x... node deploy.mjs sepolia|mainnet [--send]'); process.exit(1); }
const art = n => JSON.parse(readFileSync(new URL(`build/${n}.json`, import.meta.url)));
const provider = new ethers.JsonRpcProvider(net.rpc, Number(net.chain));
const wallet = new ethers.Wallet(process.env.ZYPAY_DEPLOY_KEY, provider);
const esc = art('ZypayEscrow');
const initCode = token => esc.bytecode + ethers.AbiCoder.defaultAbiCoder().encode(['address'], [token]).slice(2);
console.log('Carteira:', wallet.address, 'rede', name);

if (name === 'sepolia') {
  const tok = art('MockUSDC');
  if (flag !== '--send') { console.log('Saldo CELO:', ethers.formatEther(await provider.getBalance(wallet.address))); process.exit(0); }
  const usdc = await (await new ethers.ContractFactory(tok.abi, tok.bytecode, wallet).deploy()).waitForDeployment();
  const escrow = await (await new ethers.ContractFactory(esc.abi, esc.bytecode, wallet).deploy(await usdc.getAddress())).waitForDeployment();
  console.log('MockUSDC:', await usdc.getAddress(), '\nZypayEscrow:', await escrow.getAddress());
  process.exit(0);
}

// Rede principal: transação CIP-64 (tipo 0x7b) com taxa em USDC, a mesma usada pelo app.
const rpc = (m, ...p) => provider.send(m, p);
const data = initCode(net.usdc);
const [price, tip, nonce, gas] = await Promise.all([rpc('eth_gasPrice', net.adapter), rpc('eth_maxPriorityFeePerGas', net.adapter),
  rpc('eth_getTransactionCount', wallet.address, 'pending'),
  rpc('eth_estimateGas', { from: wallet.address, data, feeCurrency: net.adapter })]).then(v => v.map(BigInt));
const limit = gas * 12n / 10n;
console.log('Custo máximo estimado:', Number((limit * price + 999999999999n) / 1000000000000n) / 1e6, 'USDC');
console.log('Endereço do contrato:', ethers.getCreateAddress({ from: wallet.address, nonce }));
if (flag !== '--send') process.exit(0);
const fields = [net.chain, nonce, BigInt(tip), price, limit, '0x', 0n, data, [], net.adapter];
const enc = v => Array.isArray(v) ? v.map(enc) : typeof v === 'bigint' ? (v === 0n ? '0x' : ethers.toBeHex(v)) : v;
const packet = f => ethers.concat(['0x7b', ethers.encodeRlp(enc(f))]);
const sig = await signAsync(keccak_256(ethers.getBytes(packet(fields))), ethers.getBytes(wallet.privateKey), { format: 'recovered', prehash: false });
const raw = packet([...fields, BigInt(sig[0]), BigInt(ethers.hexlify(sig.slice(1, 33))), BigInt(ethers.hexlify(sig.slice(33)))]);
const hash = await rpc('eth_sendRawTransaction', raw);
console.log('Transação:', hash);
const receipt = await provider.waitForTransaction(hash, 1, 300000);
console.log('Status:', receipt.status, 'Contrato:', receipt.contractAddress);
const escrow = new ethers.Contract(receipt.contractAddress, esc.abi, provider);
console.log('usdc() =', await escrow.usdc(), 'FEE_WALLET =', await escrow.FEE_WALLET());
