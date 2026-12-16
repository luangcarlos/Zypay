import { panel, editBootstrap } from './ui.mjs';
import {browser,php,until} from './chrome.mjs';
import assert from 'node:assert/strict';
const chrome=await browser(), a=await php();
let b=await php();
try {
  const t=await chrome.tab(a.url);
  const pref=b.url+'p2p/bootstrap.php';
  const wait=host=>until(async()=>{const s=await t.state();return s?.status==='online'&&s.host===host&&s.preferred===pref},host,40000);

  await until(async()=> (await t.state())?.status==='online','início');
  await panel(t);
  const edit=value=>editBootstrap(t,value);
  await edit('http://invalid.example/bootstrap.php');
  assert.equal((await t.state()).preferred,'https://app.zypay.com.br/p2p/bootstrap.php');
  assert.equal(await t.run("import('./p2p/bootstrap.js').then(m=>['zypay.loan','wordpress1797367664840.app.runonflux.io'].every(h=>!m.endpoint('https://'+h+'/p2p/bootstrap.php')))"),true);
  await edit(pref);
  await wait(pref);
  console.log('OK validação e troca');
  b.close();
  await wait(a.url+'p2p/bootstrap.php');
  assert.equal(await t.run("document.querySelector('#p2pHost').value"),pref);
  await t.cmd('Page.reload');
  await until(async()=> (await t.state())?.logs.filter(l=>l.includes('Nó local')).length===2,'recarga');
  await wait(a.url+'p2p/bootstrap.php');
  console.log('OK reserva e persistência após recarga');
  b=await php(b.port);
  await wait(pref);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK retorno automático ao padrão');
}finally{a.close();b.close();await chrome.close()}
