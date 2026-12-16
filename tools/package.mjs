// Gera ZIPs só a partir de caminhos públicos e dos arquivos assinados.
// O índice temporário não altera o que estiver preparado para commit.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyRelease} from '../payments/release.js';

process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const release='p2p/release.json';
const manifest=readFileSync(release);
const id=await verifyRelease(manifest,file=>readFileSync(file));
const {files}=JSON.parse(manifest);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
for (const [path,expected] of Object.entries(files))
  if (hash(readFileSync(path))!==expected) throw Error('Arquivo divergente '+path);
const originals=Object.keys(files).filter(p=>/^pwa\/icon-\d+\.png$/.test(p)).map(p=>p+'.bin');
for (const file of originals)
  if (hash(readFileSync(file))!==files[file.slice(0,-4)]) throw Error('Ícone divergente '+file);
const runtime=[...Object.keys(files),...originals,release,'.htaccess','README.md','BOOTSTRAP.md',
  'API.md','CONTAS.md','INTEGRACOES.md','PAGAMENTOS.md','P2P.md',
  'auth/vendor/hash-wasm.LICENSE','auth/vendor/hashes/LICENSE','auth/vendor/secp256k1/LICENSE',
  'payments/vendor/jsqr/LICENSE','payments/vendor/qrcode-generator/LICENSE'];
const shared=['.htaccess','p2p/http.php','p2p/files.php','p2p/api.php'];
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
  git('archive','--format=zip','--mtime=2026-12-16T12:00:00Z','--output='+zip,tree);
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
