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

process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const raw=readFileSync('p2p/release.json'),{files}=JSON.parse(raw);
const release=await verifyRelease(raw,file=>readFileSync(file));
const boot=['BOOTSTRAP.md','p2p/api.php','p2p/bootstrap.php','p2p/files.php','p2p/release.json'];
for(const pack of ['Zypay-bootstrap','Zypay']){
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
    else {
      for(const file of [...Object.keys(files),...boot,'downloads/Zypay-bootstrap.zip','.htaccess'])
        assert.ok(unpacked.includes(file),file);
      assert.deepEqual(unpacked.filter(f=>/^index\./i.test(f)),['index.php']);
    }
    const portServer=createServer().listen(0,'127.0.0.1');
    await once(portServer,'listening');
    const address='127.0.0.1:'+portServer.address().port;
    await new Promise(resolve=>portServer.close(resolve));
    child=spawn('php',['-S',address,'-t',temp],{stdio:'ignore',windowsHide:true});
    const url='http://'+address+'/';
    await until(()=>fetch(url+'p2p/release.json').then(r=>r.ok,()=>false),'PHP extraído');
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
