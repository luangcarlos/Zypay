// Abre uma conta na edição anterior e atualiza o servidor sem trocar origem ou perfil.
import {browser,until,delay} from './chrome.mjs';
import {panel,signIn,waitFor} from './ui.mjs';
import {isolatedApache} from './apache.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,unlink,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const dir=await mkdtemp(join(tmpdir(),'zy-upgrade-'));
const revision=process.argv[2]||'ebde991';
assert.match(revision,/^[0-9a-f]{7,40}$/);
const expected=createHash('sha256').update(await readFile('p2p/release.json')).digest('hex');
let server,chrome;
try {
  const previous=execFileSync('git',['show',revision+':downloads/Zypay.zip'],{maxBuffer:16000000,windowsHide:true});
  const snapshot=join(dir,'previous.zip');
  await writeFile(snapshot,previous);
  execFileSync('tar',['-xf',snapshot,'-C',dir],{windowsHide:true});
  await unlink(snapshot);
  server=await isolatedApache({},{root:dir});
  chrome=await browser();
  const t=await chrome.tab(server.url);
  await panel(t);
  const id=(await t.state()).id;
  const wallet=`(async()=>{
    const db=await new Promise(ok=>{const r=indexedDB.open('Zypay2-Accounts:/');r.onsuccess=()=>ok(r.result)});
    const req=db.transaction('accounts').objectStore('accounts').getAll();
    const rows=await new Promise(ok=>req.onsuccess=()=>ok(req.result));
    db.close(); return rows[0].wallet.address;
  })()`;
  const address=await t.run(wallet);
  assert.match(address,/^0x[a-fA-F0-9]{40}$/);
  const before=await t.run("import('./payments/release.js').then(async m=>{const id=await m.localRelease();await m.rememberRelease(id);return id})");
  assert.notEqual(before,expected);
  await until(()=>t.run('!!navigator.serviceWorker.controller'),'PWA anterior');
  await t.close();
  execFileSync('tar',['-xf','downloads/Zypay.zip','-C',dir],{windowsHide:true});
  const current=await chrome.tab(server.url,t.browserContextId);
  await waitFor(current,'#pass');
  try {await signIn(current,'testelocal','Mesa de testes com quatro janelas!');}
  catch(e) {
    console.error(await current.run(`(async()=>{
      const hash=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),n=>n.toString(16).padStart(2,'0')).join('');
      const get=f=>fetch(f,{cache:'no-store',credentials:'omit',redirect:'error'}).then(x=>x.arrayBuffer());
      const raw=await get('p2p/release.json'),{files,history}=JSON.parse(new TextDecoder().decode(raw));
      const mismatches=[];
      for(const [file,expected] of Object.entries(files))if(file==='index.php'||!file.endsWith('.php')){
        try {if(await hash(await get(file))!==expected)mismatches.push(file);}
        catch{mismatches.push('indisponível '+file);}
      }
      const sw=await navigator.serviceWorker.getRegistration();
      const mod=await import('./payments/release.js');
      return {hash:await hash(raw),mismatches,sequence:history.length,sw:sw?.active?.scriptURL,waiting:sw?.waiting?.scriptURL,
        entry:document.querySelector('script[type="module"]').src,valid:await mod.verifyRelease(raw).catch(e=>e.message)};
    })()`),chrome.errors);
    throw e;
  }
  assert.equal(await current.run(wallet),address);
  assert.equal((await current.state()).id,id);
  await until(()=>current.run("navigator.serviceWorker.getRegistration().then(r=>[r.waiting,r.active].some(w=>w?.scriptURL.endsWith('"+expected+"')))"),'atualização verificada');
  await current.close();
  // O navegador só pode trocar o worker após o último cliente sair.
  // Deixar concluir a ativação, sem forçar skipWaiting nem limpar o perfil.
  await delay(1000);
  const next=await chrome.tab(server.url,t.browserContextId);
  await waitFor(next,'#pass');
  assert.equal(await next.run("import('./payments/release.js').then(m=>m.localRelease())"),expected);
  await signIn(next,'testelocal','Mesa de testes com quatro janelas!');
  assert.equal(await next.run(wallet),address);
  assert.equal((await next.state()).id,id);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK atualização de',revision,'para',expected,'com login, carteira, histórico certificado e identidade P2P preservados');
} finally {
  await chrome?.close();await server?.close();
  if (dirname(resolve(dir))===resolve(tmpdir())) await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
