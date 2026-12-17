// Fase 1 do plano de escala: um nó com 3 ou mais canais WebRTC abertos quase não consulta o bootstrap.
// Mede as requisições ao PHP por nó conectado e confere que mensagens e conexões novas continuam rápidas.
import assert from 'node:assert/strict';
import {browser,php,until,delay} from './chrome.mjs';

function observe(){
  window.trace={http:[]};
  const fetch=window.fetch;
  window.fetch=(url,options)=>{
    if(options?.body&&String(url).endsWith('/bootstrap.php')){
      let action='probe';
      try{const e=JSON.parse(options.body);if(!e.probe)action=JSON.parse(atob(e.payload)).action;}catch{}
      trace.http.push({at:Date.now(),action});
    }
    return fetch(url,options);
  };
  const listen=()=>{if(!window.ZypayP2P)return setTimeout(listen,20);ZypayP2P.onMessage(m=>(trace.inbox||=[]).push(m));};
  listen();
}
const init='('+observe.toString()+')();';
const N=Number(process.env.ZYPAY_QUIET_NODES||5), WINDOW=Number(process.env.ZYPAY_QUIET_WINDOW||60000);
const server=await php();
const chrome=await browser();
const tabs=[];
try{
  for(let i=0;i<N;i++){tabs.push(await chrome.tab(server.url,undefined,init));await delay(400);}
  const linked=async()=>{for(const t of tabs){const s=await t.state();if(s?.status!=='online'||(s.connected?.length??0)<3)return false;}return true;};
  await until(linked,'3 canais por nó',180000);
  // Espera todos entrarem no modo silencioso (sessões assistidas iniciais encerradas).
  await until(async()=>(await Promise.all(tabs.map(t=>t.state()))).every(s=>s?.quiet),'modo silencioso',90000);
  await delay(3000);
  const start=Date.now();
  const before=await Promise.all(tabs.map(t=>t.run('trace.http.length')));
  await delay(WINDOW);
  const after=await Promise.all(tabs.map(t=>t.run(`trace.http.slice(${0}).filter(r=>r.at>=${start}).map(r=>r.action)`)));
  const perMin=after.map(a=>a.length*60000/WINDOW);
  const avg=perMin.reduce((a,b)=>a+b,0)/N;
  const actions={};for(const a of after.flat())actions[a]=(actions[a]||0)+1;
  console.log('requisições por nó conectado por minuto',avg.toFixed(1),JSON.stringify(actions),'antes',before.join(','));
  assert.ok(await linked(),'malha manteve 3 canais por nó');
  const limit=Number(process.env.ZYPAY_QUIET_MAX??4);
  assert.ok(avg<=limit,'esperado no máximo '+limit+' req/min, medido '+avg.toFixed(1));
  // Mensagem para qualquer nó continua chegando rápido.
  const [a,b]=[tabs[0],tabs[N-1]], to=(await b.state()).id, token='quiet-'+Date.now();
  const t0=Date.now();
  await a.run(`ZypayP2P.send?ZypayP2P.send(${JSON.stringify(to)},{kind:'test',token:${JSON.stringify(token)}}):null`);
  await until(async()=>(await b.run('JSON.stringify(trace.inbox||[])')).includes(token),'mensagem entregue',15000);
  console.log('mensagem entregue em',Date.now()-t0,'ms');
  // Um nó novo encontra vizinhos sem esperar o intervalo longo.
  const late=await chrome.tab(server.url,undefined,init);tabs.push(late);
  const t1=Date.now();
  await until(async()=>((await late.state())?.connected?.length??0)>=3,'nó novo com 3 canais',90000);
  const joined=Date.now()-t1;
  console.log('nó novo conectado em',joined,'ms');
  // Com todos em modo silencioso, o primeiro canal pode esperar uma consulta de 30 s (+ variação).
  assert.ok(joined<45000);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK nós conectados consultam pouco o bootstrap e a malha segue rápida');
}catch(err){
  for(const t of tabs){const s=await t.state().catch(()=>null);if(s)console.log(s.id.slice(0,8),s.status,s.connected.length,s.logs.slice(-8).join('\n'));}
  throw err;
}finally{server.close();await chrome.close();}
