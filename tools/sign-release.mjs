import { existsSync,readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync,createHash,createPublicKey,verify,sign } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { verifyRelease } from '../payments/release.js';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const digest=data=>createHash('sha256').update(data).digest('hex');
const paths=['index.php','app.js','main.js','fraudes.html','manifest.webmanifest','service-worker.js',...['auth','integrations','payments','p2p','api','pwa'].flatMap(dir=>
  readdirSync(dir,{recursive:true}).filter(f=>/\.(m?js|php|png)$/.test(f)).map(f=>dir+'/'+f.replaceAll('\\','/')))];
const files=Object.fromEntries(paths.sort().map(p=>[p,digest(readFileSync(p))]));
for (const path of paths.filter(p=>/^pwa\/icon-\d+\.png$/.test(p)))
  writeFileSync(path+'.bin',readFileSync(path));
const path='p2p/release.json';
let history=[];
if (existsSync(path)) {
  const old=readFileSync(path);
  const previous=JSON.parse(old);
  const content=previous.version===1?[1,previous.files]:[2,previous.files,previous.history];
  const pub=createPublicKey({key:Buffer.from(previous.key,'base64'),format:'der',type:'spki'});
  if (!verify('sha256',Buffer.from(JSON.stringify(content)),{key:pub,dsaEncoding:'ieee-p1363'},Buffer.from(previous.signature,'base64')))
    throw Error('Assinatura anterior inválida. A distribuição foi preservada.');
  history=[...(previous.history||[]),digest(old)];
  const valid=await verifyRelease(old,p=>readFileSync(p)).catch(()=>null);
  if (valid && JSON.stringify(JSON.parse(old).files)===JSON.stringify(files)) {
    console.log('Distribuição já assinada',paths.length,valid);
    process.exit(0);
  }
}
// Assinatura de uma distribuição. A confiança na versão vem dos votos sobre o manifesto.
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const key=publicKey.export({format:'der',type:'spki'}).toString('base64');
const version=2;
const signature=sign('sha256',Buffer.from(JSON.stringify([version,files,history])),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64');
const manifest=JSON.stringify({version,files,history,key,signature})+'\n';
if (manifest.length>65536) throw Error('Manifesto acima do limite do bootstrap.');
writeFileSync(path,manifest);
console.log('Distribuição assinada',paths.length,digest(manifest));
