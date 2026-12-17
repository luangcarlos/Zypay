import assert from 'node:assert/strict';
import {browser,php,until} from './chrome.mjs';
import {click,panel,waitFor,submit} from './ui.mjs';
const legacy=process.argv.includes('--legacy');
const pass='Mesa de testes com quatro janelas!',user='testelocal',next='Um belo dia de dezembro 2026!',backup='Uma outra senha de teste!';
function fixture(){
  const original=fetch;
  window.sent=[];
  window.fetch=async(url,options={})=>{
    const u=new URL(url,location.href);
    if (u.origin===location.origin) return original(url,options);
    if (u.href==='https://api.textbee.dev/api/v1/gateway/send-sms') {
      const data=JSON.parse(options.body);
      if (options.headers['x-api-key']!=='token-de-teste'||data.deviceId!=='dispositivo'||data.recipients[0]!=='+5511999999999') throw Error();
      sent.push(data.message.match(/\d{8}/)[0]);
      return Response.json({data:{_id:'sms-id'}});
    }
    if (u.host==='api.coinbase.com') return Response.json({data:{currency:'USDC',rates:{BRL:'5.00'}}});
    if (u.host==='api.mercadobitcoin.net') return Response.json([{pair:'USDC-BRL',last:'5.00'}]);
    const {id,method}=JSON.parse(options.body);
    if (!['eth_chainId','eth_call'].includes(method)) throw Error();
    return Response.json({id,result:method==='eth_chainId'?'0xa4ec':'0x1e8480'});
  };
  const old=URL.createObjectURL;
  URL.createObjectURL=blob=>{window.archive=blob;return old(blob);};
  HTMLAnchorElement.prototype.click=function(){};
}
const [web,chrome]=await Promise.all([php(),browser()]);
const tab=()=>chrome.tab(web.url,undefined,'('+fixture.toString()+')()');
const go=(t,page)=>click(t,'[data-action="navigate|'+page+'"]');
const account=async t=>{
  await click(t,'#theme');
  await go(t,'Conta');
};
const logout=async t=>{
  await click(t,'#theme');
  await click(t,'[data-action=logout]');
  await click(t,'dialog [value=yes]');
  await waitFor(t,'#pass');
};
async function realClick(t,selector) {
  const point=await t.run(`(()=>{const b=document.querySelector(${JSON.stringify(selector)});b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.x+8,y:r.y+9};})()`);
  for(const type of ['mousePressed','mouseReleased']) await t.cmd('Input.dispatchMouseEvent',{...point,type,button:'left',clickCount:1});
}
async function importFile(t,content,pwd) {
  await t.run(`(()=>{const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob(${JSON.stringify(content)}),c=>c.charCodeAt(0))],'arquivo.zypay'));
    backupFile.files=dt.files;backupFile.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await submit(t,{backupImportPassword:pwd,originalLogin:next},'[data-submit=backupImport]');
  return t.run("document.getElementById('backupImportStatus')?.textContent || document.getElementById('error')?.textContent");
}
try {
  const t=await tab();
  await panel(t);
  const originalNode=(await t.state()).id;
  if (legacy) await t.run(`(async()=>{
    const {name}=await import('./p2p/store.js');
    const req=r=>new Promise(ok=>r.onsuccess=()=>ok(r.result));
    const db=await req(indexedDB.open(name));
    const store=db.transaction('local','readwrite').objectStore('local');
    const id=await req(store.get('identity'));
    delete id.portable;
    await req(store.put(id,'identity'));
    db.close();
  })()`);
  await click(t,'#settings-tab-1');
  const address=await t.run('walletAddress.value');
  await go(t,'Início');
  assert.equal(await t.run("document.querySelector('.wallet strong').textContent"),'••••••');
  await click(t,'.wallet-top button');
  await until(()=>t.run("document.querySelector('.wallet strong').textContent.includes('10,00')"),'saldo em reais');
  assert.match(await t.run("document.querySelector('.wallet>small').textContent"),/2,00 USDC/);
  await click(t,'.wallet-top button');
  assert.ok(!await t.run("document.querySelector('.wallet').textContent.includes('2,00')"));
  await t.run(`(async()=>{
    const {accessStore}=await import('./integrations/store.js');
    const req=indexedDB.open('Zypay2-Accounts:/');
    const read=r=>new Promise(ok=>r.onsuccess=()=>ok(r.result));
    const db=await read(req),s=db.transaction('accounts').objectStore('accounts');
    const row=(await read(s.getAll()))[0];db.close();
    window.ownerId=row.id;
    await accessStore(row.id,o=>{o.textbee={phase:'connected',checked:Date.now(),token:'token-de-teste',device:'dispositivo'};},true);
  })()`);
  await account(t);
  assert.equal(await t.run('accountNode.textContent'),originalNode);
  for(const type of ['text','password','text','password']) {
    await realClick(t,'[data-eye=renamePassword]');
    assert.equal(await t.run('renamePassword.type'),type);
  }
  console.log('OK saldo em reais e USDC, ocultação, ID da rede e quatro cliques físicos no olho');
  await waitFor(t,'#smsPhone');
  await click(t,'#smsTwo');
  assert.equal(await submit(t,{smsPhone:'11999999999',smsPassword:pass},'#smsForm'),'');
  await waitFor(t,'#smsCode');
  const code=await t.run('sent.at(-1)');
  assert.match(await submit(t,{smsCode:'errado'},'#smsForm'),/inválido/);
  assert.equal(await submit(t,{smsCode:code},'#smsForm'),'');
  await until(()=>t.run("document.querySelector('#smsTwo')?.checked"),'segundo fator ativado');
  await logout(t);
  await click(t,'[data-show=recover]');
  await t.run(`user.value=${JSON.stringify(user)};user.dispatchEvent(new Event('input'))`);
  await until(()=>t.run("!document.querySelector('#form .primary').hidden"),'TextBee confirmado');
  assert.equal(await t.run('sent.length'),1);
  await submit(t,{user});
  await waitFor(t,'#smsCode');
  assert.match(await t.run('document.querySelector("#form p").textContent'),/final -9999\./);
  const reset=await t.run('sent.at(-1)');
  assert.match(await submit(t,{smsCode:code,newpass:next,confirm:next}),/inválido/);
  await submit(t,{smsCode:reset,newpass:next,confirm:next});
  await waitFor(t,'#pass');
  assert.match(await submit(t,{user,pass}),/incorret/);
  await submit(t,{user,pass:next});
  await waitFor(t,'#smsCode');
  assert.equal(await t.run('!!document.querySelector("#dock")'),false);
  assert.match(await submit(t,{smsCode:reset}),/inválido/);
  await submit(t,{smsCode:await t.run('sent.at(-1)')});
  await waitFor(t,'#dock');
  await click(t,'#theme');
  await go(t,'Configurações');
  await click(t,'#settings-tab-1');
  assert.equal(await t.run('walletAddress.value'),address);
  console.log('OK celular verificado, recuperação preservou carteira, senha antiga e código de outra etapa recusados, login com SMS');
  await go(t,'Início');
  await go(t,'Receber');
  await click(t,'[data-action="receivePage|Zypay"]');
  await submit(t,{receiveValue:'15'},'[data-submit=submitReceiveAmount]');
  await waitFor(t,'#receiveCode');
  await go(t,'Transferências');
  await until(()=>t.run("!!document.querySelector('#pendingOrders .panel')"),'ordem');
  assert.ok(await t.run("pendingOrders.getBoundingClientRect().top-transferContent.firstElementChild.getBoundingClientRect().bottom>=12"));
  await go(t,'Notificações');
  assert.ok(await t.run("pendingOrders.nextElementSibling.getBoundingClientRect().top-pendingOrders.getBoundingClientRect().bottom>=12"));
  await until(()=>t.run("!document.getElementById('drawer')"),'menu fechado');
  await click(t,'#theme');
  await go(t,'Configurações');
  await click(t,'#settings-tab-4');
  await waitFor(t,'#trustPreferred');
  await click(t,'#trustPreferred');
  await waitFor(t,'#trustPassword');
  await submit(t,{trustPassword:next},'dialog form');
  await waitFor(t,'#trustPreferred:checked:enabled');
  await click(t,'#settings-tab-0');
  await submit(t,{backupLogin:next,backupPassword:backup,backupConfirmation:backup},'[data-submit=backupSave]');
  assert.match(await t.run('backupSaveStatus.textContent'),/gerado/);
  const data=await t.run("archive.arrayBuffer().then(buf=>btoa(String.fromCharCode(...new Uint8Array(buf))))");
  for(const term of [next,backup,user,address,'token-de-teste',originalNode]) assert.ok(!Buffer.from(data,'base64').includes(term));
  await t.close();
  const u=await tab();
  await waitFor(u,'#pass');
  await click(u,'[data-action=importAtLogin]');
  assert.match(await importFile(u,data,'Incorreta!'),/inválido/);
  const tampered=Buffer.from(data,'base64');tampered[tampered.length-1]^=1;
  assert.match(await importFile(u,tampered.toString('base64'),backup),/inválido/);
  assert.match(await importFile(u,data,backup),/Backup importado/);
  await until(async()=>{
    const id=(await u.state())?.id;
    return id && (legacy?id!==originalNode:id===originalNode);
  },'nó restaurado');
  await submit(u,{user,pass:next});
  await waitFor(u,'#smsCode');
  await submit(u,{smsCode:await u.run('sent.at(-1)')});
  await waitFor(u,'#dock');
  await click(u,'#theme');
  await go(u,'Configurações');
  await click(u,'#settings-tab-1');
  assert.equal(await u.run('walletAddress.value'),address);
  await click(u,'#settings-tab-4');
  await waitFor(u,'#trustPreferred:checked');
  await go(u,'Transferências');
  await until(()=>u.run("pendingOrders.innerText.includes('restaurada')"),'histórico recuperado');
  assert.deepEqual(chrome.errors,[]);
  console.log('OK espaçamento, criptografia, senha errada e arquivo alterado recusados, importação entre perfis com histórico, bootstrap confiável, carteira, TextBee, 2FA e',legacy?'migração de ID antigo':'ID preservado');
} finally {await chrome.close();web.close();}
