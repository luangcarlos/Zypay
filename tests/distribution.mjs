// Conferência sem credenciais e sem geração de transações, no XAMPP desta instalação.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { verifyRelease } from '../payments/release.js';
import { commissionAddress } from '../payments/rules.js';

const base=process.env.ZYPAY_TEST_BASE||'http://localhost/Zypay2/app/';
const headers={redirect:'error',credentials:'omit',cache:'no-store'};
const load=async file=>{
  const response=await fetch(base+file,{...headers,signal:AbortSignal.timeout(10000)});
  assert.ok(response.ok,file+' HTTP '+response.status);
  assert.equal(response.headers.get('x-content-type-options'),'nosniff',file);
  if (file==='' || file.endsWith('.html') || file==='index.php') {
    assert.equal(response.headers.get('x-frame-options'),'DENY',file);
    assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/,file);
    assert.match(response.headers.get('cache-control'),/no-store/,file);
  }
  if (file.endsWith('.js') || file.endsWith('.mjs'))
    assert.match(response.headers.get('content-type'),/^(text|application)\/javascript/i,file);
  if (!file.endsWith('.php') || file==='index.php')
    assert.match(response.headers.get('cache-control'),/no-transform/,file);
  return Buffer.from(await response.arrayBuffer());
};
const raw=await load('p2p/release.json');
assert.ok(raw.equals(await readFile(new URL('../p2p/release.json',import.meta.url))));
const release=await verifyRelease(raw,load);
const {files}=JSON.parse(raw);
for (const file of ['','index.php']) {
  const hash=createHash('sha256').update(await load(file)).digest('hex');
  assert.equal(hash,files['index.php'],'Página de entrada divergente '+file);
}
console.log('OK páginas, tipos de arquivo, cabeçalhos e manifesto assinado servido pelo Apache');
const probe=crypto.randomUUID(),challenge=crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
const url=base+'p2p/bootstrap.php';
const response=await fetch(url,{...headers,signal:AbortSignal.timeout(10000),method:'POST',
  headers:{'Content-Type':'application/json'},body:JSON.stringify({probe,challenge})});
assert.equal(response.status,200);
const info=await response.json();
assert.equal(info.service,'zypay2-p2p-v2');
assert.equal(info.endpoint,url);
assert.equal(info.probe,probe);
assert.equal(info.challenge,challenge);
assert.equal(info.commission,commissionAddress);
assert.equal(info.release,release);
console.log('OK bootstrap confirma a comissão e a versão de',Object.keys(files).length,'arquivos',release);
