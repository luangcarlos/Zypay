// Um usuário hospeda um bootstrap novo. Os outros nós descobrem o endereço pela malha,
// verificam-no com desafio, versão e comissão, e passam a usá-lo para descoberta.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {browser,php,until} from './chrome.mjs';
import {panel,editBootstrap} from './ui.mjs';

const port=async()=>{
  const s=createServer().listen(0,'127.0.0.1');
  await once(s,'listening');
  const number=s.address().port;
  await new Promise(r=>s.close(r));
  return number;
};
const pa=await port(),pb=await port();
// Nomes diferentes: para a aba de A, o servidor B não é confiável por configuração.
const a='http://127.0.0.1:'+pa+'/', b='http://localhost:'+pb+'/';
const endpoint=url=>url+'p2p/bootstrap.php';
const one=await php(pa),two=await php(pb);
const chrome=await browser();
let y,x;
try {
[y,x]=await Promise.all([a,b].map(url=>chrome.tab(url)));
  await until(async()=>(await y.state())?.status==='online','nó da rede existente',60000);
  // O operador do novo bootstrap conhece o servidor padrão da rede e escolhe o seu.
  await panel(x);
  await editBootstrap(x,endpoint(a));
  await until(async()=>(await x.state())?.host===endpoint(a),'servidor da rede',60000);
  await editBootstrap(x,endpoint(b));
  await until(async()=>{const s=await x.state();return s?.status==='online'&&s.host===endpoint(b);},'novo bootstrap',60000);
  const first=await y.state();
  assert.equal(first.federated.includes(endpoint(b)),false);
  const done=await until(async()=>{
    const s=await y.state();
    return s?.federated.includes(endpoint(b)) && s.bootstraps.includes(endpoint(b)) &&
      s.onlinePeers.includes((await x.state()).id) && s;
  },'divulgação do novo bootstrap',120000);
  assert.ok(done.logs.some(l=>l.includes('Bootstrap divulgado pela rede verificado. '+endpoint(b))));
  // A divulgação nunca torna o servidor elegível para a credencial do Asaas.
  assert.equal(await y.run(`import('./p2p/bootstrap.js').then(m=>m.trustedEndpoint('${endpoint(b)}',[]))`),false);
  // A prova de 24 bits é concluída em segundo plano, nos Web Workers, sem derrubar a rede.
  await until(async()=>(await y.state())?.strongWork===true && (await x.state())?.strongWork===true,'prova de trabalho',240000);
  assert.ok((await y.state()).logs.some(l=>l.includes('Prova de trabalho concluída')));
  assert.equal((await y.state()).status,'online');
  assert.deepEqual(chrome.errors,[]);
  console.log('OK novo bootstrap divulgado pela malha, verificado e usado sem autorizar o Asaas');
} catch(err){
  console.log(chrome.errors);
  for (const t of [y,x]) { const s=await t?.state().catch(()=>null); if (s) console.log(s.id.slice(0,8),s.host,s.federated,s.bootstraps,s.onlinePeers.map(i=>i.slice(0,8)),s.active.map(i=>i.slice(0,8)),s.logs.slice(-25).join('\n')); }
  throw err;
}
finally {one.close();two.close();await chrome.close();}
