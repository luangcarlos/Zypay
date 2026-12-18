import assert from 'node:assert/strict';
import {browser,php,until} from './chrome.mjs';
import {panel,click,submit,waitFor} from './ui.mjs';
const [web,chrome]=await Promise.all([php(),browser()]);
const pass='Mesa de testes com quatro janelas!',second='Aconteceram sete encontros hoje!';
async function verifyDraft(owner) {
  const {bank}=await import('./payments/pix.js');
  const {accessStore}=await import('./integrations/store.js');
  const {crc}=await import('./payments/rules.js');
  const {Engine}=await import('./payments/engine.js');
  const base='00020126360014BR.GOV.BCB.PIX0114teste@mail.com520400005303986540510.005802BR5905LOJAS6009SAO PAULO62070503***6304';
  const code=base+crc(base);
  await accessStore(owner,s=>{s.woovi={token:'somente-teste',checked:Date.now(),phase:'connected'};},true);
  const api=await bank(owner);
  const original=fetch;
  let approvals=0,draft,change;
  const rejected=async action=>{try {await action();return false;}catch {return true;}};
  try {
    window.fetch=async(url,opts)=>{
      const path=new URL(url).pathname.split('/').at(-1);
      if (path==='approve') {approvals++;return Response.json({payment:draft});}
      if (path==='payment'){
        draft={...JSON.parse(opts.body),status:'CREATED'};
        return Response.json({payment:draft});
      }
      if (path==='emv') return Response.json({emv:{transactionAmount:'10.00'}});
      return Response.json({payment:{...draft,...change}});
    };
    const outcomes=[];
    for (change of [{qrCode:'outra cobrança'},{value:999},{correlationID:'outra ordem'},{status:'CONFIRMED'}]) {
      outcomes.push(await rejected(()=>api.pay(code,1000,crypto.randomUUID(),async()=>{})));
    }
    change={};
    outcomes.push(await rejected(()=>api.pay(code,1000,crypto.randomUUID(),async()=>{throw Error('armazenamento indisponível');})));
    const {digest}=await import('./payments/rules.js');
    const item={kind:'payPix',done:1,agreement:{data:{pix:await digest(code)}}};
    const scope={state:{orders:[item]}};
    outcomes.push(await Engine.prototype.repeatPix.call(scope,code));
    item.done=0;item.expires=Date.now()+5000;
    outcomes.push(await rejected(()=>Engine.prototype.repeatPix.call(scope,code)));
    const unique=base.replace('***','123'),uniqueCode=unique+crc(unique);
    item.agreement.data.pix=await digest(uniqueCode);item.done=1;
    outcomes.push(await rejected(()=>Engine.prototype.repeatPix.call(scope,uniqueCode)));
    return {outcomes,approvals};
  } finally {window.fetch=original;}
}
const runJournal=async()=>{
  const {journal}=await import('./payments/journal.js');
  const name='Zypay2-Payments:/',id='012345678912';
  const req=r=>new Promise(resolve=>r.onsuccess=()=>resolve(r.result));
  const a=await journal(id);
  a.state.test='first';
  await a.save();
  const raw=await req(indexedDB.open(name));
  const first=await req(raw.transaction('accounts').objectStore('accounts').get(id));
  a.state.test='second';
  await a.save();
  const second=await req(raw.transaction('accounts').objectStore('accounts').get(id));
  await req(raw.transaction('accounts','readwrite').objectStore('accounts').put(first,id));
  const denied=async promise=>promise.then(()=>false,()=>true);
  const stale=await denied(a.guard());
  const reopen=await denied(journal(id));
  const write=await denied(a.save());
  new Uint8Array(second.data)[0]^=1;
  await req(raw.transaction('accounts','readwrite').objectStore('accounts').put(second,id));
  const corrupt=await denied(journal(id));
  raw.close();a.close();
  return {stale,reopen,write,corrupt};
};
try {
  const t=await chrome.tab(web.url);
  await panel(t);
  await click(t,'#settings-tab-1');
  await waitFor(t,'#walletEye');
  // O app não cria mais senha de transações (pedido do Luan, 18/12): sem ela, a seção nem aparece.
  assert.equal(await t.run("!document.getElementById('transactionNew') && !document.getElementById('removeTransactionOld')"),true);
  const denied=await t.run(`(async()=>{
    const m=await import('./auth/accounts.js'),account=await m.login('testelocal',${JSON.stringify(pass)});
    return m.updateAccount(account,${JSON.stringify(pass)},{transaction:${JSON.stringify(second)}},()=>true).then(()=>'criou',e=>e.message);
  })()`);
  assert.match(denied,/não cria mais/);
  const unprotectedHigh=await t.run(`(async()=>{
    const m=await import('./auth/accounts.js'),account=await m.login('testelocal',${JSON.stringify(pass)});
    const test=(cents,typed,second)=>m.authorizeWallet(account,typed,()=>true,second,{kind:'payPix',cents}).then(()=>true,e=>e.message);
    return [await test(1000,${JSON.stringify(pass)},''),await test(5001,${JSON.stringify(pass)},''),
      m.hasSession(account),await test(5001,null,''),await test(5001,null,'errada'),await test(5001,null,${JSON.stringify(pass)})];
  })()`);
  assert.deepEqual(unprotectedHigh.slice(0,3),[true,true,true]);
  assert.match(unprotectedHigh[3],/senha da conta/);
  assert.notEqual(unprotectedHigh[4],true);
  assert.equal(unprotectedHigh[5],true);
  // Conta antiga com senha de transações criada numa versão anterior: simulada pelo módulo.
  await t.run(`(async()=>{
    window.ZYPAY_TEST_TRANSACTION=true;
    const m=await import('./auth/accounts.js'),account=await m.login('testelocal',${JSON.stringify(pass)});
    await m.updateAccount(account,${JSON.stringify(pass)},{transaction:${JSON.stringify(second)}},()=>true);
    delete window.ZYPAY_TEST_TRANSACTION;
  })()`);
  await t.run('location.reload()');
  await panel(t);
  await click(t,'#settings-tab-1');
  await waitFor(t,'#transactionOld');
  await t.run("transactionLogin.closest('details').open=true");
  const change=(transactionNew,transactionOld)=>submit(t,{transactionLogin:pass,transactionOld,transactionNew,transactionConfirm:transactionNew},'[data-submit=setTransactionPassword]');
  assert.match(await change(pass,second),/diferente/);
  assert.match(await change('Outra frase longa de teste aqui!','errada'),/incorreta/);
  const checked=await t.run(`(async()=>{
    const m=await import('./auth/accounts.js'),account=await m.login('testelocal',${JSON.stringify(pass)});
    const test=secret=>m.authorizeWallet(account,${JSON.stringify(pass)},()=>true,secret,{kind:'payPix',cents:5001}).catch(()=>false);
    return [await test(''),await test('errada'),await test(${JSON.stringify(second)})];
  })()`);
  assert.deepEqual(checked,[false,false,true]);
  await click(t,'#walletEye');
  assert.match(await submit(t,{walletPassword:pass,exportCheck:'??????',exportPassword:second},'#walletForm'),/caracteres/);
  assert.equal(await t.run("walletSecret.value===''"),true);
  await click(t,'#settings-tab-4');
  await waitFor(t,'#trustPreferred');
  await click(t,'#trustPreferred');
  await waitFor(t,'#trustSecond');
  await submit(t,{trustPassword:pass,trustSecond:'errada'},'dialog form');
  await until(()=>t.run("document.querySelector('dialog .error')?.textContent.includes('incorreta')"),'tentativa negada');
  await submit(t,{trustPassword:pass,trustSecond:second},'dialog form');
  await waitFor(t,'#trustPreferred:checked:enabled');
  const owner=await t.run(`import('./auth/accounts.js').then(async m=>(await m.login('testelocal',${JSON.stringify(pass)})).id)`);
  const tampered=await t.run(`(async owner=>{
    const req=r=>new Promise(resolve=>r.onsuccess=()=>resolve(r.result));
    const db=await req(indexedDB.open('Zypay2-Asaas-Trust:/'));
    const store=db.transaction('trusted','readwrite').objectStore('trusted');
    const saved=await req(store.get(owner));
    saved.grants[0][1]='1'.repeat(130);
    await req(store.put(saved,owner));db.close();
    return (await import('./p2p/trust.js')).trustedRoutes(owner);
  })(${JSON.stringify(owner)})`);
  assert.deepEqual(tampered,[]);
  console.log('OK senha de transações distinta, proteção de valor alto, exportação e confiança Asaas');
  const drafts=await t.run(`(${verifyDraft.toString()})(${JSON.stringify(owner)})`);
  assert.deepEqual(drafts,{outcomes:Array(8).fill(true),approvals:0});
  console.log('OK QR, valor, correlação e status alterados, falha de persistência, cobrança repetida e código estático');
  assert.deepEqual(await t.run('('+runJournal.toString()+')()'),{stale:true,reopen:true,write:true,corrupt:true});
  assert.deepEqual(chrome.errors,[]);
  console.log('OK diário rejeita alteração de bytes e substituição por versão anterior');
  await click(t,'#settings-tab-1');
  await waitFor(t,'#removeTransactionOld');
  await t.run("removeTransactionOld.closest('details').open=true");
  const remove=old=>submit(t,{removeTransactionLogin:pass,removeTransactionOld:old},'[data-submit=removeTransactionPassword]');
  assert.match(await remove('errada'),/incorreta/);
  assert.equal(await remove(second),'');
  await until(()=>t.run("!document.getElementById('removeTransactionOld') && !document.getElementById('transactionOld') && !document.getElementById('transactionNew')"),'senha de transações removida');
  const unprotected=await t.run(`(async()=>{
    const m=await import('./auth/accounts.js'),account=await m.login('testelocal',${JSON.stringify(pass)});
    const test=cents=>m.authorizeWallet(account,${JSON.stringify(pass)},()=>true,'',{kind:'payPix',cents}).then(()=>true,e=>e.message);
    return [account.protected,await test(1000),await test(5001)];
  })()`);
  assert.equal(unprotected[0],false);
  assert.equal(unprotected[1],true);
  assert.equal(unprotected[2],true);
  console.log('OK remoção da senha de transações: exige a atual; sem ela, a senha da conta confirma valores altos');
} finally {await chrome.close();web.close();}
