import {browser,until} from './chrome.mjs';
import {waitFor,register,signIn} from './ui.mjs';
import {isolatedApache} from './apache.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const dir=await mkdtemp(join(tmpdir(),'zy-update-'));
let server,chrome;
try {
  const zip=fileURLToPath(new URL('../downloads/Zypay.zip',import.meta.url));
  execFileSync('tar',['-xf',zip,'-C',dir],{windowsHide:true});
  const script=join(dir,'p2p/rtc.js');
  const original=await readFile(script,'utf8');
  const pack=join(dir,'pwa/client.bin');
  const manifest=join(dir,'p2p/release.json');
  const raw=await readFile(manifest);
  const version=createHash('sha256').update(raw).digest('hex');
  const different=original+'\nwindow.differentEdition=true;\n';
  await writeFile(script,different);
  server=await isolatedApache({},{root:dir});
  chrome=await browser();
  const load=async()=>{
    const t=await chrome.tab(server.url);
    await waitFor(t,'#pass');
    return t;
  };
  const check=async t=>{
    assert.equal(await t.run("!!navigator.serviceWorker.controller"),true);
    assert.equal(await t.run('!!window.differentEdition'),false);
    assert.equal(await t.run("import('./payments/release.js').then(m=>m.localRelease())"),version);
    assert.equal(await t.run("fetch('./p2p/rtc.js').then(x=>x.text())"),original);
  };
  const first=await load();
  await check(first);
  const pass='Senha temporária para ensaio de distribuição!';
  assert.equal(await register(first,'edicao',pass),'');
  await first.run("document.querySelector('[data-show=login]').click()");
  await signIn(first,'edicao',pass);
  console.log('OK cadastro e login com JS divergente no servidor e edição íntegra no pacote');
  assert.equal(await first.run(`(async()=>{
    const {checkUpgrade}=await import('./payments/release.js');
    const raw=await (await fetch('./p2p/release.json')).arrayBuffer();
    await checkUpgrade(raw,'${version}','${version}');
    return checkUpgrade(raw,'${version}','f'.repeat(64)).then(()=>false,()=>true);
  })()`),true);
  assert.equal(await first.run(`(async()=>{
    for (const key of await caches.keys()) {
      if (await (await caches.open(key)).delete('./p2p/rtc.js')) return true;
    }
    return false;
  })()`),true);
  await check(first);
  assert.equal(await first.run("caches.match('./p2p/rtc.js').then(r=>r.text())"),original);
  console.log('OK recusa de histórico desconexo e reparação de módulo removido do cache');
  const bad=JSON.parse(await readFile(pack));
  bad['p2p/rtc.js']=Buffer.from(different).toString('base64');
  await writeFile(pack,JSON.stringify(bad));
  await writeFile(manifest,Buffer.concat([raw,Buffer.from(' ')]));
  await first.cmd('Page.reload',{ignoreCache:false});
  await until(()=>first.run('!!document.getElementById("pass")').catch(()=>false),'reabertura');
  await check(first);
  await signIn(first,'edicao',pass);
  console.log('OK última edição e conta preservadas na atualização incompleta');
  await writeFile(manifest,raw);
  const empty=await load();
  assert.equal(await empty.run("import('./payments/release.js').then(m=>m.localRelease()).then(()=>true,()=>false)"),false);
  assert.match(await register(empty,'edicao',pass),/validar os arquivos/);
  console.log('OK instalação limpa recusa dois conjuntos inválidos');
  await writeFile(script,original);
  const fallback=await load();
  await check(fallback);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK arquivos originais validados quando o pacote está corrompido');
} finally {
  await chrome?.close();
  await server?.close();
  if (dirname(resolve(dir))===resolve(tmpdir()))
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
