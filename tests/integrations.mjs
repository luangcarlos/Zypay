import assert from 'node:assert/strict';
import { browser, php, until } from './chrome.mjs';
import { click, panel, waitFor, signIn, register } from './ui.mjs';

// Apenas nos perfis temporários do teste. Nenhum segredo real nem envio de SMS.
function useFixtures() {
  window.checks = [];
  window.fail = '';
  window.violations = [];
  document.addEventListener('securitypolicyviolation', e => violations.push(e.effectiveDirective));
  const original = fetch;
  window.fetch = async (url, options = {}) => {
    const dest = new URL(url, location.href);
    if (dest.host==='api.coinbase.com') return Response.json({data:{currency:'USDC',rates:{BRL:'5'}}});
    if (dest.host==='api.mercadobitcoin.net') return Response.json([{pair:'USDC-BRL',last:'5'}]);
    if (dest.origin===location.origin && !dest.pathname.endsWith('bootstrap.php')) return original(url,options);
    if (['forno.celo.org','celo.drpc.org','celo-rpc.publicnode.com'].includes(dest.host)) {
      const {id,method} = JSON.parse(options.body);
      if (!['eth_chainId','eth_call'].includes(method) || new Headers(options.headers).has('Authorization')) violations.push('RPC');
      return Response.json({id,result:method === 'eth_chainId' ? '0xa4ec' : '0x0'});
    }
    const envelope = dest.pathname.endsWith('/bootstrap.php') ? JSON.parse(options.body) : {};
    const req = envelope.payload ? JSON.parse(atob(envelope.payload)) : {};
    if (dest.pathname.endsWith('/bootstrap.php') && req.action !== 'asaas-status') return original(url, options);
    const response = (body, status = 200) => Response.json(body, { status });
    const headers = new Headers(options.headers);
    const device = { _id:'664a9b8cd0e1f2a3b4c5d6e7', enabled:fail !== 'disabled' };
    let id, token, body;
    if (dest.href === 'https://api.woovi.com/api/v1/company' && !options.method) {
      id = 'woovi';
      token = headers.get('Authorization');
      body = {company:{officialName:'Empresa de teste'}};
    } else if (dest.href === location.origin + '/p2p/bootstrap.php' && options.method === 'POST' && envelope.signature && req.endpoint === dest.href) {
      id = 'asaas';
      token = req.token;
      body = {ok:true,service:'asaas',nonce:req.nonce};
    } else if (dest.href === 'https://api.textbee.dev/api/v1/gateway/devices' && !options.method) {
      id = 'textbee';
      token = headers.get('x-api-key');
      body = {data:[device]};
    } else {
      violations.push('Rota não prevista');
      throw Error('Rota não prevista');
    }
    checks.push(id);
    if (options.redirect !== 'error' || options.cache !== 'no-store') violations.push('cache');
    if (fail === 'wait') await new Promise(resolve => {window.release = resolve;});
    if (fail === 'invalid') return response({});
    if (fail === 'offline') throw TypeError('offline');
    if (fail === 'denied' || token !== 'teste-' + id) return response({error:'detalhes internos'},401);
    return response(body);
  };
}

const init = '(' + useFixtures.toString() + ')()';
const save = 'Salvar credenciais', test = 'Testar conexão com a API';
const connect = 'Conectar', disconnect = 'Cancelar conexão';
const status = t => t.run("document.querySelector('#integrationStatus')?.textContent");
const label = t => t.run("document.querySelector('#integrationAction')?.textContent");
async function expect(t, expected) {
  await until(async () => await label(t) === expected, expected, 5000);
}
async function press(t, expected) {
  await click(t,'#integrationAction');
  await expect(t,expected);
}
async function select(t, id) {
  await click(t,'#settings-tab-2');
  const group = id === 'textbee' ? 'recovery' : 'payments';
  await waitFor(t,'[data-open='+group+']');
  assert.equal(await t.run("!!document.querySelector('#integrations .primary')"),false);
  await click(t,'[data-open='+group+']');
  await waitFor(t,'[data-open='+id+']');
  await click(t,'[data-open='+id+']');
  await waitFor(t,'#integrationForm');
}
async function blocked(t,id) {
  await click(t,'#settings-tab-2');
  await waitFor(t,'[data-open=payments]');
  await click(t,'[data-open=payments]');
  await waitFor(t,'[data-open='+id+']:disabled');
  await click(t,'[data-open='+id+']');
  assert.equal(await t.run("!!document.querySelector('#integrationForm')"),false);
}
async function edit(t, id, value) {
  await t.run(`(() => {
    const input = document.getElementById('${id}');
    input.focus();
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  assert.equal(await label(t), save);
}
async function prepare(t, id) {
  await select(t,id);
  await edit(t,'integrationToken','teste-'+id);
  await press(t,test);
  await press(t,connect);
}
const chrome = await browser(), server = await php();
try {
  const t = await chrome.tab(server.url, undefined, init);
  await panel(t);
  await blocked(t,'asaas');
  await click(t,'#settings-tab-4');
  await waitFor(t,'#trustPreferred');
  await click(t,'#trustPreferred');
  await waitFor(t,'#trustPassword');
  await t.run("trustPassword.value='Mesa de testes com quatro janelas!';trustPassword.form.requestSubmit()");
  await waitFor(t,'#trustPreferred:checked:enabled');
  await select(t,'woovi');
  await edit(t,'integrationToken','errado');
  await press(t,test);
  assert.deepEqual(await t.run('checks'),[]);
  await press(t,test);
  assert.match(await status(t),/recusado/);
  assert.doesNotMatch(await status(t), /detalhes internos/);
  await edit(t,'integrationToken','teste-woovi');
  await press(t,test);
  await t.run("fail='invalid'");
  await press(t,test);
  assert.match(await status(t),/inesperada/);
  await t.run("fail=''");
  await press(t,connect);
  await t.run("fail='denied'");
  await press(t,test);
  assert.match(await status(t),/recusado/);
  await edit(t,'integrationToken','teste-woovi');
  await press(t,test);
  await t.run("fail=''");
  await press(t,connect);
  await press(t,disconnect);
  assert.equal(await t.run("getComputedStyle(document.getElementById('integrationAction')).backgroundColor"),'rgb(185, 28, 28)');
  assert.equal(await t.run("document.getElementById('integrationToken').value"),'');
  console.log('OK Woovi, falhas, edição, reteste, revalidação ao conectar e cancelamento em vermelho');

  await blocked(t,'asaas');
  await select(t,'woovi');
  await press(t,test);
  await prepare(t,'asaas');
  await press(t,disconnect);
  await blocked(t,'woovi');
  await select(t,'textbee');
  await edit(t,'integrationDevice','');
  await edit(t,'integrationToken','teste-textbee');
  await press(t,test);
  await press(t,test);
  assert.match(await status(t),/ID do dispositivo/);
  await edit(t,'integrationDevice','664a9b8cd0e1f2a3b4c5d6e7');
  await press(t,test);
  await select(t,'textbee');
  await expect(t,test);
  await t.run("document.getElementById('integrationToken').dispatchEvent(new Event('input',{bubbles:true}))");
  await expect(t,test);
  await t.run("fail='disabled'");
  await press(t,test);
  assert.match(await status(t),/desativado/);
  await t.run("fail=''");
  await press(t,connect);
  await press(t,disconnect);
  console.log('OK exclusividade da instituição, troca para Asaas e TextBee independente com dispositivo habilitado');

  assert.ok(await t.run(`(async()=>{
    const {name}=(await indexedDB.databases()).find(d=>d.name.startsWith('Zypay2-Integrations:'));
    const req=r=>new Promise(resolve=>r.onsuccess=()=>resolve(r.result));
    const db=await req(indexedDB.open(name));
    const [record]=await req(db.transaction('accounts').objectStore('accounts').getAll());
    db.close();
    return Object.keys(record).sort().join(',')==='ciphertext,iv,key' &&
      record.key.extractable===false && record.key.algorithm.name==='AES-GCM' &&
      record.key.algorithm.length===256 && record.iv.length===12 &&
      !new TextDecoder().decode(record.ciphertext).includes('teste-') &&
      !JSON.stringify([sessionStorage,localStorage]).includes('teste-');
  })()`));
  await t.run("const now=Date.now; Date.now=()=>now()+601000;document.getElementById('theme').click()");
  await waitFor(t,'#pass');
  await t.run("checks.length=0; window.dispatchEvent(new Event('online'))");
  await until(()=>t.run("checks.length===2"),'execução com tela bloqueada');
  assert.deepEqual(await t.run("checks.sort()"),['asaas','textbee']);
  assert.equal(await t.run("!!document.querySelector('#integrationForm,#dock')"),false);
  await t.run('Date.now=now');
  await register(t,'outra','Uma frase para testes isolados!');
  await click(t,'[data-show=login]');
  await signIn(t,'outra','Uma frase para testes isolados!');
  await click(t,'#theme');
  await click(t,'[data-action="navigate|Configurações"]');
  await blocked(t,'asaas');
  await click(t,'#settings-tab-4');
  await waitFor(t,'#trustPreferred');
  await click(t,'#trustPreferred');
  await waitFor(t,'#trustPassword');
  await t.run("trustPassword.value='Uma frase para testes isolados!';trustPassword.form.requestSubmit()");
  await waitFor(t,'#trustPreferred:checked:enabled');
  await select(t,'asaas');
  await expect(t,save);
  console.log('OK cifra no IndexedDB, consultas com bloqueio automático e isolamento entre contas');

  const a=await chrome.tab(server.url,t.browserContextId,init);
  const b=await chrome.tab(server.url,t.browserContextId,init);
  await Promise.all([panel(a),panel(b)]);
  await click(b,'[data-action="navigate|Mercado"]');
  await waitFor(b,'#marketContent');
  await select(a,'asaas');
  await expect(a,disconnect);
  await press(a,test);
  await waitFor(b,'#marketLocked');
  await press(a,connect);
  assert.ok(await b.run("!!document.querySelector('#marketLocked')"));
  await click(b,'[data-action=linkPayment]');
  await waitFor(b,'[data-open=payments]');
  console.log('OK Mercado bloqueado após desconexão em outra aba, mesmo com TextBee e Asaas testado');
  await select(b,'woovi');
  await press(b,connect);
  await Promise.all([a,b].map(async tab=>{
    await tab.run("fail='wait'");
    await click(tab,'#integrationAction');
    await until(()=>tab.run('!!window.release'),'aguardar a API');
  }));
  await Promise.all([a,b].map(tab=>tab.run("fail='';release()")));
  await until(async()=>[await label(a),await label(b)].filter(s=>s===disconnect).length===1,'uma conexão ativa');
  const active=await label(a)===disconnect?a:b;
  await blocked(active===a?b:a,active===a?'woovi':'asaas');
  await press(active,test);
  assert.equal(await active.run("!!document.querySelector('[data-remove],#integrationEnvironment')"),false);
  await select(active,'textbee');
  await expect(active,disconnect);
  await active.run("fail='offline'; window.dispatchEvent(new Event('online'))");
  await until(async()=>/consultar a API/.test(await status(active)), 'detectar indisponibilidade em segundo plano');
  await edit(active,'integrationToken','teste-textbee');
  await press(active,test);
  await active.run("fail=''");
  await press(active,connect);
  await press(active,disconnect);
  await active.run("fail='denied';window.dispatchEvent(new Event('online'))");
  await expect(active,test);
  assert.match(await status(active),/recusado/);
  console.log('OK edição após queda da API, reconexão e revogação detectada em segundo plano');
  for (const tab of [t,a,b]) assert.deepEqual(await tab.run('violations'),[]);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK persistência, concorrência entre abas, desconexão sem opção de apagar');
}finally{
  server.close();
  await chrome.close();
}
