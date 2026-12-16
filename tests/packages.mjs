import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {verifyRelease} from '../payments/release.js';
import {until} from './chrome.mjs';
import {channel,generateKey} from '../api/client.js';

process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const raw=readFileSync('p2p/release.json'),{files}=JSON.parse(raw);
const release=await verifyRelease(raw,file=>readFileSync(file));
const boot=['.htaccess','BOOTSTRAP.md','p2p/api.php','p2p/bootstrap.php','p2p/files.php','p2p/http.php','p2p/release.json'];
const api=['.htaccess','API.md','api/Client.php','api/client.js','api/index.php','p2p/api.php','p2p/files.php','p2p/http.php'];
const packs=['Zypay-api','Zypay-bootstrap','Zypay'];
assert.deepEqual(readdirSync('downloads').sort(),packs.map(p=>p+'.zip'));
for(const pack of packs){
  const temp=mkdtempSync(join(tmpdir(),'zy-extract-'));
  let child;
  try {
    const zip='downloads/'+pack+'.zip';
    const list=execFileSync('tar',['-tf',zip],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
    assert.ok(list.every(file=>/^[\w.\/-]+$/.test(file) && !file.startsWith('/') && !file.includes('..')));
    execFileSync('tar',['-xf',zip,'-C',temp],{windowsHide:true});
    const all=readdirSync(temp,{recursive:true,withFileTypes:true});
    assert.ok(all.every(e=>!e.isSymbolicLink()));
    const unpacked=list.filter(file=>!file.endsWith('/')).sort();
    for(const file of unpacked) assert.ok(readFileSync(join(temp,file)).equals(readFileSync(file)),file);
    if(pack==='Zypay-bootstrap') assert.deepEqual(unpacked,boot);
    else if(pack==='Zypay-api') assert.deepEqual(unpacked,api);
    else {
      for(const file of [...Object.keys(files),...boot,...api,'downloads/Zypay-bootstrap.zip','downloads/Zypay-api.zip'])
        assert.ok(unpacked.includes(file),file);
      assert.deepEqual(unpacked.filter(f=>/^index\./i.test(f)),['index.php']);
      assert.ok(!unpacked.some(f=>/institucional|^site\.css$|^zypay\.png$|^\.git\//i.test(f)));
    }
    const portServer=createServer().listen(0,'127.0.0.1');
    await once(portServer,'listening');
    const address='127.0.0.1:'+portServer.address().port;
    await new Promise(resolve=>portServer.close(resolve));
    child=spawn('php',['-S',address,'-t',temp],{stdio:'ignore',windowsHide:true});
    const url='http://'+address+'/';
    await until(()=>fetch(url+(pack==='Zypay-api'?'api/client.js':'p2p/release.json')).then(r=>r.ok,()=>false),'PHP extraído');
    const pipe=await channel(url+(pack==='Zypay-bootstrap'?'p2p/bootstrap.php':'api/index.php'),generateKey());
    const id=crypto.randomUUID(),at=Date.now();
    const item=await pipe.pack('request',id,at,{action:'saldo',params:{}});
    await pipe.post('submit',{item});
    assert.deepEqual(await pipe.open('request',await pipe.post('poll')),{action:'saldo',params:{}});
    await pipe.post('reply',{item:await pipe.pack('response',id,at,{ok:true})});
    const result=await pipe.post('result',{id});
    assert.deepEqual(await pipe.open('response',result),{ok:true});
    await assert.rejects(pipe.post('reply',{item:await pipe.pack('response',id,at,{ok:false})}),/409/);
    if(pack==='Zypay-api') {
      assert.equal((await fetch(url+'p2p/bootstrap.php')).status,404);
      assert.equal((await fetch(url+'api/index.php',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({probe:crypto.randomUUID()})})).status,400);
      console.log('OK API isolada, pedido e resposta cifrados, resposta conflitante recusada, sem bootstrap público');
      continue;
    }
    if(pack==='Zypay') {
      const verified=await verifyRelease(raw,file=>fetch(url+file).then(r=>r.arrayBuffer()));
      assert.equal(verified,release);
      assert.ok(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(readFileSync('index.php')));
    }
    const probe=crypto.randomUUID(),challenge=crypto.randomUUID().replaceAll('-','').repeat(2);
    const endpoint=url+'p2p/bootstrap.php';
    const data=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({probe,challenge})}).then(r=>r.json());
    assert.equal(data.probe,probe);
    assert.equal(data.endpoint,endpoint);
    assert.equal(data.release,release);
    console.log('OK',zip,unpacked.length,'arquivos idênticos e servidor PHP isolado',data.release);
  } finally {
    if(child && child.exitCode===null){const ended=once(child,'exit');child.kill();await ended;}
    rmSync(temp,{recursive:true,force:true,maxRetries:3});
  }
}
