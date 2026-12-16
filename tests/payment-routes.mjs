import assert from 'node:assert/strict';
import { browser, php, until } from './chrome.mjs';
import { panel, editBootstrap } from './ui.mjs';

function observe() {
  const send = window.fetch;
  window.routes = [];
  window.failure = 0;
  window.fetch = async (url, options) => {
    if (String(url).endsWith('/bootstrap.php')) {
      const { payload } = JSON.parse(options.body);
      const req = payload && JSON.parse(atob(payload));
      if (req?.action === 'asaas-pix') {
        routes.push(String(url));
        if (!JSON.parse(options.body).signature || req.token!=='fixture' || req.endpoint!==url ||
            options.redirect!=='error' || options.cache!=='no-store') throw Error('rota insegura');
        if (failure && routes.length===1) return Response.json({}, {status:failure});
        const pix = {
          balance:{balance:50}, keys:{data:[{key:'123456',status:'ACTIVE'}]},
          create:{id:'qr1',payload:'000201teste'},charge:{data:[{pixQrCodeId:'qr1',status:'RECEIVED',billingType:'PIX',value:10}]},
          pay:{id:'pagamento'},payment:{id:'pagamento',value:-10,status:'DONE',endToEndIdentifier:'E1234567890123456789012345678901'}
        }[req.pix.op];
        if (window.wrongAmount && req.pix.op==='charge') pix.data[0].value=10.001;
        if (window.wrongAmount && req.pix.op==='payment') pix.value=-9.999;
        return Response.json({service:'asaas',ok:true,nonce:req.nonce,pix});
      }
      if (req?.action === 'asaas-status') {
        routes.push(String(url));
        if (failure && routes.length === 1) return Response.json({}, { status: failure });
        return Response.json({ service: 'asaas', ok: true, nonce: req.nonce });
      }
    }
    return send(url, options);
  };
}
const chrome = await browser(), main = await php(), preferred = await php(), peer = await php();
const address = s => s.url + 'p2p/bootstrap.php';
try {
  const t = await chrome.tab(main.url, undefined, '(' + observe.toString() + ')()');
  await panel(t);
  await t.run("import('./auth/accounts.js').then(async m=>{window.testAccount=await m.login('testelocal','Mesa de testes com quatro janelas!')})");
  await editBootstrap(t,address(preferred));
  await until(async () => {
    const s = await t.state();
    return s.status === 'online' && s.host === address(preferred);
  }, 'bootstrap preferido');
  const check = (saved, status = 0) => t.run(`(async()=>{
    routes.length=0; failure=${status};
    const {check}=await import('./integrations/providers.js');
    const issue=await check('asaas',{token:'fixture',bootstrap:${JSON.stringify(saved)}},new AbortController().signal,testAccount.id);
    return {issue,routes};
  })()`);
  const a = address(preferred), b = address(main), c = address(peer);
  const market=()=>t.run("import('./integrations/service.js').then(m=>m.hasPaymentLink(testAccount.id))");
  const trust=(url,enabled)=>t.run(`import('./p2p/trust.js').then(m=>m.trustRoute(testAccount,${JSON.stringify(url)},${enabled},'Mesa de testes com quatro janelas!'))`);
  assert.deepEqual(await check(a),{issue:'bootstrap',routes:[]});
  await trust(a,true);
  assert.deepEqual(await check(a,503),{issue:'bootstrap',routes:[a]});
  await trust(b,true);
  await trust(a,false);
  assert.deepEqual(await check(b),{issue:null,routes:[b]});
  assert.deepEqual(await check(a),{issue:'bootstrap',routes:[]});
  await trust(a,true);
  // Apenas operações inválidas chegam ao PHP local. Nenhuma requisição ao Asaas.
  const rejected=await t.run(`(async()=>{
    const {asaasRequest}=await import('./p2p/app.js');
    const url=${JSON.stringify(a)}, results=[];
    for (const pix of [{op:'url',url:'https://example.org/'},{op:'payment',ref:'../test'},{op:'pay',cents:-1}]) {
      const req=await asaasRequest(url,url,'fixture',pix,testAccount.id);
      const r=await XMLHttpRequestStatus(url,req.body);
      results.push(r);
    }
    function XMLHttpRequestStatus(url,body) {return new Promise(resolve=>{
      const request=new XMLHttpRequest();
      request.open('POST',url);
      request.setRequestHeader('Content-Type','application/json');
      request.onload=()=>resolve(request.status);
      request.onerror=()=>resolve(0);
      request.send(body);
    });}
    return results;
  })()`);
  assert.deepEqual(rejected,[400,400,400]);
  assert.deepEqual(await check(a), {issue:null,routes:[a]});
  assert.deepEqual(await check(a,503), {issue:'bootstrap',routes:[a]});
  assert.deepEqual(await check(a,401), {issue:'denied',routes:[a]});
  assert.deepEqual(await check(c), {issue:'bootstrap',routes:[]});
  const pix = (host,status,operation)=>t.run(`(async()=>{
    routes.length=0;failure=${status};
    const {accessStore}=await import('./integrations/store.js');
    const {bank}=await import('./payments/pix.js');
    const id=testAccount.id;
    await accessStore(id,s=>{s.asaas={bootstrap:${JSON.stringify(host)},token:'fixture',phase:'connected',checked:Date.now()};},true);
    try {const p=await bank(id);return {value:await (${operation}),routes};}
    catch {return {value:false,routes};}
  })()`);
  assert.deepEqual(await pix(c,0,'p.received("qr1",1000)'),{value:false,routes:[]});
  assert.deepEqual(await pix(a,0,'p.create(1000,"teste")'),{value:{ref:'qr1',code:'000201teste'},routes:[a,a]});
  assert.deepEqual(await pix(a,503,'p.received("qr1",1000)'),{value:false,routes:[a]});
  assert.deepEqual(await pix(a,401,'p.received("qr1",1000)'),{value:false,routes:[a]});
  assert.deepEqual(await pix(a,0,'p.received("qr1",1001)'),{value:false,routes:[a]});
  await t.run('window.wrongAmount=true');
  assert.equal((await pix(a,0,'p.received("qr1",1000)')).value,false);
  assert.ok(!(await pix(a,0,'p.paid("pagamento",1000)')).value);
  await t.run('window.wrongAmount=false');
  assert.deepEqual(await pix(a,503,'p.pay("teste",1000,"teste")'),{value:false,routes:[a]});
  assert.deepEqual(await pix(a,0,'p.pay("teste",1000,"teste")'),{value:'pagamento',routes:[a]});
  assert.deepEqual(await pix(a,0,'p.paid("pagamento",1000)'),{value:'E1234567890123456789012345678901',routes:[a]});
  assert.equal(await market(),true);
  assert.ok(await t.run(`(async()=>{
    const {Engine}=await import('./payments/engine.js');
    const check=Engine.prototype.checkPixReceipt;
    const used={end:'E1234567890123456789012345678901'},order={};
    const owner={state:{orders:[used,order]}};
    check.call(owner,used,used.end);
    try {check.call(owner,order,used.end);return false;} catch {}
    check.call(owner,order,'E1234567890123456789012345678902');
    return true;
  })()`));
  console.log('OK rotas PIX do Asaas, saldo da cobrança, comprovante e nenhuma repetição após POST ambíguo');
  preferred.close();
  await until(async () => (await t.state()).host !== a, 'queda do preferido');
  assert.equal(await market(),false);
  assert.deepEqual(await check(a), {issue:'bootstrap',routes:[]});
  await trust(a,false);
  assert.deepEqual(await check(a),{issue:'bootstrap',routes:[]});
  await trust(a,true);
  assert.deepEqual(await pix(a,0,'p.received("qr1",1000)'),{value:false,routes:[]});
  const back=await php(preferred.port);
  try {
    assert.equal(await market(),true);
    assert.deepEqual(await check(a),{issue:null,routes:[a]});
    assert.deepEqual(await pix(a,0,'p.received("qr1",1000)'),{value:true,routes:[a]});
  } finally {back.close();}
  assert.deepEqual(chrome.errors,[]);
  console.log('OK servidor autorizado, sem desvio, retorno da rota, recusa de credencial, destino externo bloqueado e queda real do preferido');
} finally {
  main.close(); preferred.close(); peer.close(); await chrome.close();
}
