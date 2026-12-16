import {isolatedApache} from './apache.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname,basename} from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {verifyRelease} from '../payments/release.js';

process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const dir=await mkdtemp(join(tmpdir(),'zy-host-'));
const app=join(dir,'app');
try {
  await mkdir(app);
  execFileSync('tar',['-xf','downloads/Zypay.zip','-C',app],{windowsHide:true});
  const rules=await readFile('.htaccess');
  assert.deepEqual(await readFile(join(app,'.htaccess')),rules);
  await writeFile(join(dir,'.htaccess'),rules);
  await writeFile(join(dir,'index.html'),'raiz');
  for(const [root,minimal] of [[dir,false],[app,false],[app,true]]) {
    const server=await isolatedApache({},{root,minimal});
    try {
      if (root===dir) assert.equal(await (await fetch(server.url)).text(),'raiz');
      const base=server.url+(root===dir?'app/':'');
      const read=async path=>{
        const response=await fetch(base+path,{redirect:'error'});
        assert.equal(response.status,200,path);
        if (path.endsWith('.js')) assert.match(response.headers.get('content-type'),/javascript/);
        if (!minimal && !path.endsWith('.md')) assert.match(response.headers.get('cache-control'),/no-transform/);
        return Buffer.from(await response.arrayBuffer());
      };
      assert.deepEqual(await read(''),await readFile('index.php'));
      await verifyRelease(await read('p2p/release.json'),read);
      if (!minimal) {
        const download=await fetch(base+'downloads/Zypay.zip',{redirect:'manual'});
        assert.equal(download.status,302);
        assert.equal(download.headers.get('location'),'https://github.com/luangcarlos/Zypay/raw/refs/heads/main/downloads/Zypay.zip');
      }
      assert.equal((await fetch(base+'api/index.php')).status,405);
      assert.equal((await fetch(base+'p2p/bootstrap.php')).status,405);
      console.log('OK Apache',root===dir?'subdiretório com index.html no nível superior':'raiz própria',minimal?'sem mod_headers e mod_rewrite':'com cabeçalhos e redirecionamento de download');
    } finally {await server.close();}
  }
} finally {
  if (dirname(resolve(dir))===resolve(tmpdir()) && basename(dir).startsWith('zy-host-'))
    await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
