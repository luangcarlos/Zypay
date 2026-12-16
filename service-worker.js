import {verifyRelease} from './payments/release.js';

const root=self.registration.scope;
const prefix='zypay-static:'+root+':';
const build=new URL(self.location.href).searchParams.get('build');
const version=prefix+build;
const manifest='p2p/release.json';

self.addEventListener('install',event=>event.waitUntil((async()=>{
  // Só publica o cache depois de validar todos os bytes estáticos da mesma versão.
  const assets=new Map();
  async function load(path) {
    const url=new URL(path,root).href;
    const response=await fetch(url,{cache:'no-store',credentials:'omit',redirect:'error'});
    if (response.status!==200) throw Error('Recurso indisponível.');
    const data=await response.arrayBuffer();
    if (path.endsWith('.png.bin')) {
      // Substitui o PNG transformado antes de publicar o cache verificado.
      assets.set(url.slice(0,-4),new Response(data,{headers:{'Content-Type':'image/png'}}));
    } else assets.set(url,new Response(data,{headers:response.headers}));
    return data;
  }
  if (await verifyRelease(await load(manifest),load)!==build) throw Error('Versão divergente.');
  const cache=await caches.open(version);
  await Promise.all([...assets].map(([url,response])=>cache.put(url,response)));
})()));

self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for (const name of await caches.keys())
    if (name.startsWith(prefix) && name!==version) await caches.delete(name);
  await self.clients.claim();
})()));

self.addEventListener('fetch',event=>{
  const {request}=event;
  if (request.method!=='GET' || !request.url.startsWith(root)) return;
  const path=request.url.slice(root.length) || 'index.php';
  if (path!==manifest && path!=='index.php' && path!=='fraudes.html' &&
      !/^(?:[\w-]+\/)*[\w.-]+\.(?:m?js|webmanifest|png)$/.test(path)) return;
  // Não armazena respostas de navegação, credenciais, POSTs ou tráfego da rede.
  event.respondWith(fetch(request).catch(async err=>{
    const cached=await caches.match(root+path,{cacheName:version});
    if (cached) return cached;
    throw err;
  }));
});
