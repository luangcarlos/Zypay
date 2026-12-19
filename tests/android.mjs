// Interface produzida pelo Gradle no domínio HTTPS do WebView. PHP, perfis e TLS locais.
import {browser,php,until} from './chrome.mjs';
import {click,panel,waitFor} from './ui.mjs';
import {createServer} from 'node:https';
import {request} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {X509Certificate,createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const base=new URL('../../apk/build/generated/zyAssets/',import.meta.url);
const inventory=JSON.parse(await readFile(new URL('zy-version.json',base)));
const hash=b=>createHash('sha256').update(b).digest();
assert.equal(hash(await readFile(new URL('../p2p/release.json',import.meta.url))).toString('hex'),inventory.release);
const dir=await mkdtemp(join(tmpdir(),'zy-appassets-'));
const name='appassets.androidplatform.net',domain='app.zypay.com.br';
const mime={html:'text/html',php:'text/html',js:'application/javascript',json:'application/json',
  png:'image/png',webmanifest:'application/manifest+json',css:'text/css'};
let chrome,web,tls;
try {
  const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
  const windows=process.platform==='win32';
  execFileSync(windows?'C:/xampp/apache/bin/openssl.exe':'openssl',['req','-new','-newkey','rsa:2048',
    '-nodes','-x509','-days','1','-keyout',key,'-out',cert,'-subj','/CN='+name,'-addext','subjectAltName=DNS:'+name],
    {windowsHide:true,stdio:'ignore',cwd:dir,env:{...process.env,...(windows?{OPENSSL_CONF:'C:/xampp/apache/conf/openssl.cnf'}:{})}});
  const crt=await readFile(cert);
  const pin=hash(new X509Certificate(crt).publicKey.export({type:'spki',format:'der'})).toString('base64');
  web=await php(0,{ZYPAY_TLS_PROXIES:'127.0.0.1',ZYPAY_TLS_HOSTS:domain});
  tls=createServer({key:await readFile(key),cert:crt},async(req,res)=>{
    if(req.headers.host!==name) return res.writeHead(403).end();
    if(req.url==='/p2p/bootstrap.php'){
      const remote=request(web.url+'p2p/bootstrap.php',{method:req.method,headers:{...req.headers,host:domain,'x-forwarded-proto':'https'}},
        r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});
      remote.on('error',()=>res.writeHead(502).end());
      req.pipe(remote);
      return;
    }
    const file=req.url.slice(1);
    if(!Object.hasOwn(inventory.assets,file))return res.writeHead(404).end();
    const data=await readFile(new URL(file,base));
    assert.equal(hash(data).toString('hex'),inventory.assets[file],file);
    res.writeHead(200,{'Content-Type':mime[file.split('.').at(-1)]||'application/octet-stream',
      'Content-Security-Policy':"frame-ancestors 'none'; frame-src 'none'",'Cache-Control':'no-store'}).end(data);
  }).listen(0,'127.0.0.1');
  await once(tls,'listening');
  chrome=await browser(['--host-resolver-rules=MAP '+name+' 127.0.0.1:'+tls.address().port,
    '--ignore-certificate-errors-spki-list='+pin,'--no-proxy-server']);
  const intercept=`{
    const local=window.fetch;
    window.fetch=(url,opt)=>{
      const u=new URL(url,location.href);
      if(u.hostname==='${domain}' && u.pathname==='/p2p/bootstrap.php')return local('https://${name}'+u.pathname,opt);
      if(u.origin!==location.origin)throw TypeError('isolado');
      return local(url,opt);
    };
  }`;
  const mobile=await chrome.tab('https://'+name+'/mobile.html',undefined,intercept);
  await mobile.cmd('Emulation.setDeviceMetricsOverride',{width:360,height:720,deviceScaleFactor:2,mobile:true});
  await panel(mobile);
  assert.equal(await mobile.run('!!window.ZypayAndroid'),true);
  // Folha de estilo (assets/css, com SRI), logotipos (assets/img) e filtro de dados (Trusted Types) ativos.
  assert.equal(await mobile.run('getComputedStyle(document.body).backgroundColor'),'rgb(247, 246, 250)');
  assert.equal(await mobile.run('[...document.querySelectorAll("header img.logo")].every(i=>i.complete && i.naturalWidth>0)'),true);
  assert.equal(await mobile.run('!!window.trustedTypes?.defaultPolicy'),true);
  assert.equal(await mobile.run('!!navigator.serviceWorker.controller'),false);
  await until(async()=> (await mobile.state())?.status==='online','Android no PHP local');
  assert.equal(await mobile.run('document.querySelectorAll("#dock").length'),1);
  await until(()=>mobile.run('!document.getElementById("drawer")'),'fechar menu');
  await click(mobile,'#theme');
  assert.equal(await mobile.run('!!document.querySelector("[data-action=installApp]")'),false);
  await click(mobile,'[data-action="navigate|Sobre o Zypay"]');
  await waitFor(mobile,'[href="https://github.com/luangcarlos/Zypay-Android"]');
  assert.ok(await mobile.run('document.documentElement.scrollWidth<=innerWidth'));
  await click(mobile,'#dock button');
  await waitFor(mobile,'.wallet');
  const other=await chrome.tab(web.url,undefined,intercept);
  const id=(await mobile.state()).id;
  await until(async()=> (await other.state())?.connected.includes(id),'conexão Android e web',55000);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK interface React gerada, cadastro, login, navegação, Sobre, mesmo bootstrap PHP e conexão com cliente web');
} catch(e) {console.error(chrome?.errors);throw e;}
finally {
  await chrome?.close();
  tls?.closeAllConnections();tls?.close();web?.close();
  if(dirname(resolve(dir))===resolve(tmpdir()))await rm(dir,{recursive:true,force:true,maxRetries:5});
}
