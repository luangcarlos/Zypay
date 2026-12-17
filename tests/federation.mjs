import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {browser,php,until} from './chrome.mjs';

const port=async()=>{
  const s=createServer().listen(0,'127.0.0.1');
  await once(s,'listening');
  const number=s.address().port;
  await new Promise(r=>s.close(r));
  return number;
};
const pa=await port(),pb=await port();
const a='http://127.0.0.1:'+pa+'/', b='http://localhost:'+pb+'/';
const endpoint=url=>url+'p2p/bootstrap.php';
const one=await php(pa,{ZYPAY_BOOTSTRAPS:endpoint(b)});
const two=await php(pb,{ZYPAY_BOOTSTRAPS:endpoint(a)});
const chrome=await browser();
try {
  const init=`if (!sessionStorage.direct) window.RTCPeerConnection=undefined;
  window.BroadcastChannel=undefined; AbortSignal.any=undefined; AbortSignal.timeout=undefined;`;
  const tabs=await Promise.all([a,b].map(x=>chrome.tab(x,undefined,init)));
  const states=()=>Promise.all(tabs.map(t=>t.state()));
  const [left,right]=tabs;
  await left.cmd('Emulation.setDeviceMetricsOverride',{width:360,height:760,deviceScaleFactor:2,mobile:true});
  await until(async()=>(await states()).every(s=>s?.assisted.length===1 && !s.connected.length),'sessão entre servidores distintos',65000);
  const [first,last]=await states();
  assert.deepEqual([first.host,last.host],[endpoint(a),endpoint(b)]);
  assert.deepEqual(first.assisted,[last.id]);
  assert.deepEqual(last.assisted,[first.id]);
  await right.run('window.inbox=[];ZypayP2P.onMessage(m=>inbox.push(m));void 0');
  const packet=await left.run(`import('./p2p/app.js').then(m=>m.sendPeer('${last.id}',{test:'rede'}))`);
  await until(()=>right.run('inbox.length===1'),'mensagem entre servidores');
  const [msg]=await right.run('inbox');
  assert.deepEqual([msg.from,msg.id,msg.live,msg.route,msg.payload],[first.id,packet.id,true,'assisted',{test:'rede'}]);
  console.log('OK duas origens, dois bootstraps independentes, sessão assistida ponta a ponta e mensagem autenticada');
  for(const t of tabs) await t.run("sessionStorage.direct='1'");
  await Promise.all(tabs.map(t=>t.cmd('Page.reload')));
  await until(async()=>(await states()).every(s=>s?.connected.length===1 && s.onlinePeers.length===1),'WebRTC entre origens',65000);
  assert.deepEqual((await states()).map(s=>s.id),[first.id,last.id]);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK WebRTC entre origens, retorno sem duplicação, sem BroadcastChannel e sem atalhos de AbortSignal');
} catch(err){console.log(chrome.errors);throw err;}
finally {one.close();two.close();await chrome.close();}
