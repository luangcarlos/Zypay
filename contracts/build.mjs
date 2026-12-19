// Compila os contratos com solc (npm) e grava contracts/build/*.json (abi + bytecode).
// Uso: cd contracts && npm install && node build.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import solc from 'solc';
process.chdir(fileURLToPath(new URL('./', import.meta.url)));
const sources = Object.fromEntries(['ZypayEscrow.sol', 'ZypayEscrowV2.sol', 'ZypayEscrowV3.sol', 'test/MockUSDC.sol', 'test/MockUSDC3.sol'].map(f => [f, { content: readFileSync(f, 'utf8') }]));
const input = { language: 'Solidity', sources, settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'paris',
  outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } } } };
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (out.errors || []).filter(e => e.severity === 'error');
for (const e of out.errors || []) console.error(e.formattedMessage);
if (errors.length) process.exit(1);
mkdirSync('build', { recursive: true });
for (const [file, contracts] of Object.entries(out.contracts))
  for (const [name, c] of Object.entries(contracts))
    writeFileSync(`build/${name}.json`, JSON.stringify({ compiler: solc.version(), source: file, abi: c.abi,
      bytecode: '0x' + c.evm.bytecode.object, deployedBytecode: '0x' + c.evm.deployedBytecode.object }, null, 1) + '\n');
console.log('ok', solc.version());
