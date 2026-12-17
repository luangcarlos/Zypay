// Carteira fixa da comissão: 0x2994468a60f4843986bc0c7C604d2478aD7bDB46.
// Nenhum par, bootstrap ou maioria de votos pode trocar o destino das taxas.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { commissionAddress, digest, fee } from '../payments/rules.js';
import { checksum, quote, signStep, verifyPlan, token } from '../payments/celo.js';
import { majority } from '../payments/majority.js';
import { signed, offender } from '../payments/journal.js';
import { newIdentity } from '../p2p/protocol.js';
import { utils } from '../auth/vendor/secp256k1/index.js';
import { addressOf } from '../auth/wallet.js';

const official='0x2994468a60f4843986bc0c7C604d2478aD7bDB46';
assert.equal(commissionAddress,official);
assert.equal(checksum(official),official);
assert.notEqual(checksum(official.toLowerCase()),official.toLowerCase());
// O PHP do bootstrap responde a mesma carteira nos votos.
const php=await readFile(new URL('../p2p/bootstrap.php',import.meta.url),'utf8');
assert.deepEqual([...php.matchAll(/0x[0-9a-fA-F]{40}/g)].map(m=>m[0]),[official]);
// Nenhum outro endereço Celo pode aparecer no código que assina ou confere pagamentos.
const allowed=new Set([official.toLowerCase(),token,'0x2f25deb3848c207fc8e0c34035b3ba7fc157602b']);
for (const dir of ['payments','p2p','auth','api','integrations']) {
  for (const file of await readdir(new URL('../'+dir,import.meta.url),{recursive:true})) {
    if (!/\.(js|php)$/.test(file) || /vendor/.test(file)) continue;
    const text=await readFile(new URL('../'+dir+'/'+file,import.meta.url),'utf8');
    for (const [found] of text.matchAll(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g))
      assert.ok(allowed.has(found.toLowerCase()),dir+'/'+file+' contém '+found);
  }
}
console.log('OK carteira da comissão fixa no cliente e no bootstrap, checksum EIP-55 e nenhum outro destino no código');

// O plano assinado não carrega o destino da comissão: o assinador sempre deriva a constante.
const secret=utils.randomSecretKey(),from=addressOf(secret),to=addressOf(utils.randomSecretKey());
globalThis.fetch=async(url,options)=>{
  const {method,id}=JSON.parse(options.body);
  return Response.json({id,result:{eth_chainId:'0xa4ec',eth_getTransactionCount:'0x1',eth_call:'0x3b9aca00',
    eth_gasPrice:'0x2540be400',eth_maxPriorityFeePerGas:'0x1',eth_estimateGas:'0x30d40',eth_blockNumber:'0x100'}[method]});
};
const evil='0x'+'1'.repeat(40);
for (const kind of ['zypay','payPix','receivePix']) {
  const d={type:'agreement',node:'a'.repeat(64),client:'b'.repeat(64),id:crypto.randomUUID(),kind,from,to,
    gross:2000000,cents:1000,price:5000000,probe:1,audit:1};
  d.minimum=kind==='receivePix'?d.gross:(await quote(d,await digest(d))).net;
  const q=await quote(d,await digest(d));
  await verifyPlan(d,q);
  const last=await signStep({...q,commissionAddress:evil,wallet:evil,feeWallet:evil},secret,2);
  const input=last.raw.slice(last.raw.indexOf('a9059cbb'));
  assert.equal('0x'+input.slice(32,72),official.toLowerCase(),kind);
  assert.equal(parseInt(input.slice(72,136),16),fee(d.gross));
  await assert.rejects(verifyPlan(d,{...q,commission:q.commission-1}));
  await assert.rejects(verifyPlan(d,{...q,commission:0}));
}
secret.fill(0);
console.log('OK o assinador ignora campos de carteira injetados e a comissão de 0,5% vai sempre à carteira fixa');

// Maioria de votos maliciosos só bloqueia a negociação. Nunca redireciona a taxa.
const release='c'.repeat(64),payer={commission:official,release};
const node=(i,commission)=>({who:'n'+i,role:'node',commission,release});
assert.throws(()=>majority([node(1,evil),node(2,evil),node(3,evil),{...node(4,official),role:'bootstrap'}],payer),/carteira/);
assert.throws(()=>majority([node(1,official)],{...payer,commission:evil}),/carteira/);
assert.throws(()=>majority([node(1,official)],{...payer,commission:official.toLowerCase()}),/carteira/);
assert.equal(majority([node(1,official.toLowerCase()),node(2,evil),node(3,official)],payer).agree,2);
// Bootstrap recém-publicado numa versão que o aparelho não conhece, com a carteira oficial:
// confirma a carteira e não derruba a negociação. Outra carteira continua bloqueando.
const fresh={who:'https://boot',role:'bootstrap',commission:official,release:'e'.repeat(64)};
assert.equal(majority([fresh],payer).decision,'carteira');
assert.equal(majority([fresh],payer).external,1);
assert.throws(()=>majority([{...fresh,commission:evil}],payer),/carteira/);
assert.throws(()=>majority([fresh,node(1,evil)],payer),/carteira/);
console.log('OK votos por outra carteira não redirecionam a comissão e a maioria maliciosa bloqueia a negociação');

// Um voto assinado por outra carteira é prova contra o nó que votou.
const [voter,other]=await Promise.all([newIdentity(),newIdentity()]);
const base={type:'vote',node:voter.id,id:crypto.randomUUID(),challenge:'d'.repeat(64),at:Date.now(),work:voter.work,release};
assert.equal(await offender([await signed(voter,{...base,commission:evil})]),voter.id);
await assert.rejects(offender([await signed(voter,{...base,commission:official})]));
await assert.rejects(offender([await signed(voter,{...base,commission:official.toLowerCase()})]));
const honest=await signed(voter,{...base,commission:official});
await assert.rejects(offender([{...honest,data:{...honest.data,commission:evil}}]),/Assinatura/);
await assert.rejects(offender([{...honest,key:other.key,data:{...honest.data,commission:evil}}]));
console.log('OK voto assinado com outra carteira bloqueia o votante e voto adulterado por terceiros é rejeitado');
