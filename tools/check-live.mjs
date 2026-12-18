// Vigia de integridade: confere se o app no ar é uma versão publicada na main e se cada
// arquivo servido tem o hash assinado no manifesto. Roda de hora em hora no GitHub Actions;
// se falhar, o GitHub avisa por e-mail. Uso: node tools/check-live.mjs [https://app.zypay.com.br/]
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {verifyRelease} from '../payments/release.js';
import {listed} from '../pwa/published.js';

const site=new URL(process.argv[2]||'https://app.zypay.com.br/');
const main=readFileSync(fileURLToPath(new URL('../p2p/release.json',import.meta.url)));
const sha=data=>createHash('sha256').update(data).digest('hex');
const stamp=Date.now();
async function get(path,attempt=0) {
  const url=new URL(path,site);
  url.searchParams.set('vigia',String(stamp));
  try {
    const r=await fetch(url,{cache:'no-store',redirect:'error',headers:{'User-Agent':'Zypay-vigia/1'},signal:AbortSignal.timeout(20000)});
    if (r.status!==200) throw Error(path+': HTTP '+r.status);
    return new Uint8Array(await r.arrayBuffer());
  } catch(err) {
    // Uma queda passageira do servidor não é adulteração: tenta de novo antes de falhar.
    if (attempt<3) {await new Promise(r=>setTimeout(r,5000*(attempt+1)));return get(path,attempt+1);}
    throw err;
  }
}
const problems=[];
const raw=await get('p2p/release.json');
const id=sha(raw);
if (!await listed(id,main)) problems.push('A versão no ar ('+id.slice(0,12)+') não existe na main do GitHub.');
let checked=0;
try {
  await verifyRelease(raw,async path=>{checked++;return get(path);});
} catch(err) {problems.push('Arquivo no ar diferente do manifesto assinado: '+err.message);}
// O navegador atualiza o service worker pelo endereço com ?build=; ele tem que ser o assinado.
const files=JSON.parse(new TextDecoder().decode(raw)).files;
const sw=await get('service-worker.js?build='+id).catch(err=>{problems.push(err.message);return null;});
if (sw && sha(sw)!==files['service-worker.js']) problems.push('service-worker.js servido com ?build= difere do assinado.');
if (problems.length) {
  console.error('ALERTA DE INTEGRIDADE em '+site.href+'\n- '+problems.join('\n- '));
  process.exit(1);
}
console.log('OK: '+site.href+' na versão '+id.slice(0,12)+' ('+checked+' arquivos conferidos).');
