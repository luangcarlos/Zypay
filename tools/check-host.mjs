import {readFileSync as read} from 'node:fs';
import {createHash} from 'node:crypto';
import {verifyRelease} from '../payments/release.js';
import assert from 'node:assert/strict';
const base=new URL(process.argv[2]);
assert.ok(base.protocol==='https:' || ['localhost','127.0.0.1','[::1]'].includes(base.hostname));
assert.ok(!base.username && !base.password && !base.search && !base.hash && base.pathname.endsWith('/'));
const local=path=>read(new URL('../'+path,import.meta.url));
const digest=b=>createHash('sha256').update(b).digest('hex');
const manifest='p2p/release.json';
const version=await verifyRelease(local(manifest),local);
async function remote(file) {
  const response=await fetch(new URL(file,base),{redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(18000)});
  assert.equal(response.status,200,file);
  if (file.endsWith('.js') || file.startsWith('service-worker.js?')) assert.match(response.headers.get('content-type')||'',/javascript/i,file);
  return Buffer.from(await response.arrayBuffer());
}
const raw=await remote(manifest);
assert.equal(digest(raw),version,'O manifesto publicado não corresponde à edição local.');
assert.equal(digest(await remote(manifest+'?update=1')),version);
assert.equal(digest(await remote('')),digest(local('index.php')),'A página inicial foi modificada.');
const pack=JSON.parse(await remote('pwa/client.bin?build='+version));
const load=f=>Buffer.from(pack[f],'base64');
assert.equal(await verifyRelease(load(manifest),load),version);
assert.equal(digest(await remote('service-worker.js?build='+version)),digest(local('service-worker.js')));
const different=[];
assert.equal(await verifyRelease(raw,async file=>{
  const bytes=await remote(file);
  if(!file.endsWith('.png') && digest(bytes)!==digest(local(file))) different.push(file);
  return bytes;
}).catch(error=>{console.error('Divergências',different);throw error;}),version);
console.log('OK versão, arquivos, pacote e entrada',base.href,version);
