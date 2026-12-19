// Gera ZIPs só a partir de caminhos públicos e dos arquivos assinados.
// O índice temporário não altera o que estiver preparado para commit.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyRelease,assetList} from '../payments/release.js';

process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const release='p2p/release.json';
const manifest=readFileSync(release);
const id=await verifyRelease(manifest,file=>readFileSync(file));
const {files,history}=JSON.parse(manifest);
const timestamp=new Date(Date.UTC(2026,11,16,12,0,history.length*2)).toISOString();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
for (const [path,expected] of Object.entries(files))
  if (hash(readFileSync(path))!==expected) throw Error('Arquivo divergente '+path);
const assets=Object.keys(assetList(readFileSync('pwa/assets.js')));
const originals=[...Object.keys(files).filter(p=>/^pwa\/icon-\d+\.png$/.test(p)),...assets.filter(p=>p.endsWith('.png'))].map(p=>p+'.bin');
for (const file of originals)
  if (!readFileSync(file).equals(readFileSync(file.slice(0,-4)))) throw Error('Imagem divergente '+file);
// Representação de transporte do cliente. Nunca inclui código PHP executável.
const client='pwa/client.bin';
const staticFiles=[...Object.keys(files).filter(p=>!p.endsWith('.php') || p==='index.php' || p==='fraudes.php'),...assets];
for (const page of ['index.php','fraudes.php'])
  if (readFileSync(page,'utf8').includes('<?')) throw Error('A página '+page+' deve ser estática.');
const encoded=Object.fromEntries(staticFiles.map(p=>[p,readFileSync(p).toString('base64')]));
if (await verifyRelease(manifest,p=>Buffer.from(encoded[p],'base64'))!==id) throw Error('Pacote divergente');
writeFileSync(client,JSON.stringify({...encoded,[release]:manifest.toString('base64')}));
// Páginas de erro: lógica em erro.php, HTML em views/, estilo e logotipos em assets/.
const errors=['erro.php','views/erro.php','assets/css/erro.css','assets/img/logo-claro.png','assets/img/logo-escuro.png'];
const runtime=[...new Set([...Object.keys(files),...assets,...originals,...errors]),release,client,'.htaccess','README.md','BOOTSTRAP.md',
  'API.md','CONTAS.md','INTEGRACOES.md','PAGAMENTOS.md','P2P.md',
  'auth/vendor/hash-wasm.LICENSE','auth/vendor/hashes/LICENSE','auth/vendor/secp256k1/LICENSE',
  'payments/vendor/jsqr/LICENSE','payments/vendor/qrcode-generator/LICENSE'];
const shared=['.htaccess','p2p/http.php','p2p/files.php','p2p/api.php',...errors];
const minimal=[...shared,'BOOTSTRAP.md',release,'p2p/bootstrap.php'];
const apiOnly=[...shared,'API.md','api/index.php','api/client.js','api/Client.php'];
if (hash(readFileSync('icon.png'))!==files['pwa/icon-192.png']) throw Error('Ícone da aplicação divergente');
const dir=mkdtempSync(join(tmpdir(),'zy-pack-'));
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',windowsHide:true,
  env:{...process.env,GIT_INDEX_FILE:join(dir,'index')}});
function archive(zip,paths) {
  git('read-tree','--empty');
  git('add','--',...paths);
  const tree=git('write-tree').trim();
  git('archive','--format=zip','--mtime='+timestamp,'--output='+zip,tree);
  console.log(hash(readFileSync(zip)),zip);
}
try {
  mkdirSync('downloads',{recursive:true});
  console.log('Versão',id);
  const boot='downloads/Zypay-bootstrap.zip';
  const api='downloads/Zypay-api.zip';
  archive(boot,minimal);
  archive(api,apiOnly);
  archive('downloads/Zypay.zip',[...runtime,'icon.png',boot,api]);
} finally {rmSync(dir,{recursive:true,force:true});}
