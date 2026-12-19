import assert from 'node:assert/strict';
import {browser,php,until} from './chrome.mjs';
import {panel,click,waitFor,signIn} from './ui.mjs';

const [chrome,web]=await Promise.all([browser(),php()]);
try {
  const t=await chrome.tab(web.url,undefined,`{
    const original=window.fetch;
    window.fetch=async(url,options)=>{
      const u=new URL(url,location.href);
      if (u.origin===location.origin) {
        if (window.recode && u.pathname.endsWith('.png')) return new Response('imagem transformada pelo CDN');
        return original(url,options);
      }
      if (sessionStorage.offline || u.hostname==='app.zypay.com.br') throw Error('offline');
      if (u.host==='api.github.com') {
        // Sem APK da mesma versão da PWA: o menu deve usar o APK mais recente publicado.
        if (u.pathname.includes('/releases/tags/')) return new Response('{}',{status:404});
        const apk=tag=>({draft:false,published_at:tag==='teste-000000000002'?'2026-12-17T04:00:00Z':'2026-12-17T03:00:00Z',
          assets:[{name:'Zypay.apk',browser_download_url:'https://github.com/luangcarlos/Zypay-Android/releases/download/'+tag+'/Zypay.apk'}]});
        return Response.json([apk('teste-000000000001'),apk('teste-000000000002'),{draft:true,assets:[]}]);
      }
      if (u.host==='api.coinbase.com') return Response.json({data:{currency:'USDC',rates:{BRL:'5.00'}}});
      if (u.host==='api.mercadobitcoin.net') return Response.json([{pair:'USDC-BRL',last:'5.00'}]);
      const {id,method}=JSON.parse(options.body);
      if (!['eth_chainId','eth_call'].includes(method)) throw Error();
      return Response.json({id,result:method==='eth_chainId'?'0xa4ec':'0x1e8480'});
    };
    window.recode=!sessionStorage.cdnTested;
    sessionStorage.cdnTested='1';
  }`);
  await panel(t);
  await until(()=>t.run("!!navigator.serviceWorker.controller"),'controle do service worker',12000);
  const state=await t.state();
  assert.equal(state.preferred,'https://app.zypay.com.br/p2p/bootstrap.php');
  assert.deepEqual([...state.bootstraps].sort(),[state.preferred,web.url+'p2p/bootstrap.php'].sort());
  await until(async()=> (await t.state()).host===web.url+'p2p/bootstrap.php','reserva da instalação');
  assert.equal(await t.run("document.querySelectorAll('#asaasTrust input:not(:checked)').length"),2);
  const manifest=await t.cmd('Page.getAppManifest');
  assert.equal(manifest.url,web.url+'manifest.webmanifest');
  assert.equal(JSON.parse(manifest.data).display,'standalone');
  assert.deepEqual(manifest.errors,[]);
  const {installabilityErrors}=await t.cmd('Page.getInstallabilityErrors');
  assert.deepEqual(installabilityErrors.filter(e=>!['not-in-incognito','incognito','not-in-main-frame','in-incognito'].includes(e.errorId)),[]);
  console.log('OK manifesto, ícones, service worker, preferência global e reserva local, Chrome',installabilityErrors);
  await until(()=>t.run("!document.getElementById('drawer')"),'menu fechado');
  await click(t,'#theme');
  assert.equal(await t.run(`document.querySelector('[data-action="installApp"]').nextElementSibling.textContent.trim()`),'Sobre o Zypay');
  await t.run("document.addEventListener('click',e=>{if(e.target.href?.endsWith('.apk')){e.preventDefault();window.download=e.target.href}},true);const nativeClick=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.href.endsWith('.apk')){window.download=this.href;return}nativeClick.call(this)}");
  await click(t,'[data-action=installApp]');
  await until(()=>t.run('!!window.download'),'download do APK');
  assert.equal(await t.run('window.download'),'https://github.com/luangcarlos/Zypay-Android/releases/download/teste-000000000002/Zypay.apk');
  await until(()=>t.run("!document.getElementById('drawer')"),'menu fechado');
  await t.run("(()=>{const original=window.matchMedia;window.matchMedia=q=>q==='(display-mode: standalone)'?{matches:true}:original(q)})()");
  await click(t,'#theme');
  assert.equal(await t.run("!!document.querySelector('[data-action=installApp]')"),false);
  await until(()=>t.run("/^v1\\.0\\.\\d+$/.test(document.querySelector('.drawer .app-version').textContent)"),'versão no menu');
  assert.ok(await t.run("(()=>{const d=document.querySelector('.drawer').getBoundingClientRect(),v=document.querySelector('.drawer .app-version').getBoundingClientRect();return d.right-v.right<40 && d.bottom-v.bottom<60})()"),'versão no canto inferior direito');
  await click(t,'[data-action="navigate|Sobre o Zypay"]');
  await waitFor(t,'#termos');
  await until(()=>t.run("/^Versão 1\\.0\\.\\d+ \\([0-9a-f]{12}\\)$/.test(document.querySelector('.about-version').textContent)"),'versão no Sobre');
  assert.equal(await t.run('document.querySelectorAll("#licencas li").length'),6);
  assert.ok(await t.run("[termos,privacidade].every(el=>el.getBoundingClientRect().top-el.previousElementSibling.getBoundingClientRect().bottom>=10)"));
  await click(t,'#termos summary');
  await click(t,'#privacidade summary');
  assert.equal(await t.run('document.querySelectorAll("details[open]").length'),2);
  assert.deepEqual(await t.run('Array.from(document.querySelectorAll("a[download]"),a=>new URL(a.href).pathname).sort()'),
    ['/downloads/Zypay-api.zip','/downloads/Zypay-bootstrap.zip','/downloads/Zypay.zip']);
  assert.equal(await t.run('document.querySelector("article a").href'),'https://github.com/luangcarlos/Zypay');
  assert.equal(await t.run('document.querySelector("article a:nth-of-type(2)").href'),'https://github.com/luangcarlos/Zypay-Android');
  await t.cmd('Emulation.setDeviceMetricsOverride',{width:360,height:720,deviceScaleFactor:1,mobile:true});
  assert.ok(await t.run('document.documentElement.scrollWidth<=innerWidth'));
  const files=await t.run('caches.keys().then(async names=>(await (await caches.open(names[0])).keys()).map(r=>new URL(r.url).pathname))');
  assert.ok(files.includes('/index.php') && files.includes('/p2p/release.json'));
  assert.equal(files.filter(x=>x.endsWith('.php') && x!=='/index.php' && x!=='/fraudes.php').length,0);
  console.log('OK menu, APK publicado mais recente, Sobre, termos, privacidade, links, celular e cache só de arquivos estáticos');
  const normal=await chrome.tab(web.url,null);
  await until(()=>normal.run("!!navigator.serviceWorker.controller"),'Chrome fora do modo anônimo');
  await until(async()=>!(await normal.cmd('Page.getInstallabilityErrors')).installabilityErrors.length,'elegibilidade de instalação');
  console.log('OK Chrome sem erros de instalação no perfil normal temporário');
  await normal.close();
  await click(t,'[data-action="navigate|Início"]');
  const balance=()=>t.run("document.querySelector('.wallet strong').textContent");
  assert.equal(await balance(),'••••••');
  await click(t,'.wallet-top button');
  await until(async()=>(await balance()).includes('10,00'),'saldo visível');
  await t.run("sessionStorage.offline='1'");
  web.close();
  await until(()=>fetch(web.url).then(()=>false,()=>true),'servidor desligado');
  console.log('OK servidor desligado');
  await t.cmd('Page.reload',{ignoreCache:false});
  await until(()=>t.run('!!document.getElementById("pass")').catch(()=>false),'login offline');
  assert.equal(await t.run("import('./payments/release.js').then(m=>m.localRelease()).then(id=>id.length)"),64);
  console.log('OK primeira abertura offline');
  await signIn(t,'testelocal','Mesa de testes com quatro janelas!');
  await until(async()=>(await balance()).includes('10,00'),'último saldo após reiniciar offline');
  assert.match(await t.run("document.querySelector('.wallet>small').textContent"),/2,00 USDC/);
  await click(t,'.wallet-top button');
  await until(()=>t.run("navigator.locks.query().then(x=>!x.held.some(k=>k.name.includes(':home:')))"),'preferência salva');
  console.log('OK saldo offline e preferência salva');
  await t.cmd('Page.reload',{ignoreCache:false});
  await until(()=>t.run('!!document.getElementById("pass")').catch(()=>false),'login offline oculto');
  await signIn(t,'testelocal','Mesa de testes com quatro janelas!');
  await until(()=>t.run("!!document.querySelector('.wallet')?.refreshBalance"),'preferência recuperada');
  assert.equal(await balance(),'••••••');
  console.log('OK último saldo após reinício sem internet e preferências mostrar e ocultar');
  assert.deepEqual(chrome.errors,[]);
  console.log('OK abertura da interface e autenticação da versão em modo offline');
} finally {web.close();await chrome.close();}
