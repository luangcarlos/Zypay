import assert from 'node:assert/strict';
import { browser, php, until } from './chrome.mjs';
import { click, waitFor, panel, submit, signIn } from './ui.mjs';
import { crc, commissionAddress } from '../payments/rules.js';
import {zypay,channel} from '../api/client.js';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

const pass='Mesa de testes com quatro janelas!';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const act=(t,name)=>click(t,'[data-action="'+name+'"]');
// A tela da ordem não tem mais "Consultar andamento" (o motor avança sozinho a cada 10 s).
// Para não esperar o ciclo, o teste dispara a mesma ação por um botão temporário.
const refresh=t=>t.run(`(()=>{if(!document.getElementById('orderStatus'))return;const b=document.createElement('button');b.dataset.action='refreshOrder';b.hidden=true;document.getElementById('screen').append(b);b.click();b.remove();})()`);
// Erros do início de uma operação aparecem na janela de etapas (com os logs); fecha a janela depois.
async function refused(t,pattern,label) {
  await until(()=>t.run(`${pattern}.test((document.querySelector('#zyProcessing .zy-close')?.style.display==='' ?
    document.querySelector('#zyProcessing .zy-text').textContent+' '+(document.querySelector('#zyProcessing .zy-logs textarea')?.value||'') : '')+' '+(document.getElementById('payError')?.textContent||''))`),label);
  await t.run("document.querySelector('#zyProcessing .zy-close')?.click()");
}
const tlv=(tag,value)=>tag+String(value.length).padStart(2,'0')+value;
const pix='000201'+tlv('26',tlv('00','br.gov.bcb.pix')+tlv('01','test@example.com'))+
  '520400005303986540510.005802BR5905LOJAS6009SAO PAULO62070503***6304';
const brcode=pix+crc(pix);

// Bloquear toda saída financeira. O teste usa os canais WebRTC, o PHP e chaves temporárias reais.
function fixture(code) {
  // Estes cenários cobrem o fluxo anterior (clientes e mediadores sem escrow).
  window.ZYPAY_LEGACY_ONLY=true;
  // E simulam a outra ponta na versão anterior, com o envio de teste (probe:1).
  window.ZYPAY_FORCE_PROBE=true;
  const original=fetch;
  window.NDEFReader=class {
    async write(value,{signal,overwrite}) {
      if (signal.aborted || overwrite) throw Error('etiqueta protegida');
      mock.tag=value;
    }
    async scan({signal}) {
      if (!signal.aborted) this.onreading({message:{records:[{recordType:'text',data:new TextEncoder().encode(mock.tag)}]}});
    }
  };
  window.mock={chain:{},txs:[],balance:'0x3b9aca00',woovi:[],fail:false};
  window.fetch=async(url,options={})=>{
    const dest=new URL(url,location.href);
    if (dest.host==='api.coinbase.com') return Response.json({data:{currency:'USDC',rates:{BRL:'5'}}});
    if (dest.host==='api.mercadobitcoin.net') return Response.json([{pair:'USDC-BRL',last:'5'}]);
    if (dest.origin===location.origin) {
      if (dest.pathname.endsWith('bootstrap.php')) {
        const req=JSON.parse(options.body);
        if (req.payload && JSON.parse(atob(req.payload)).action==='asaas-pix') throw Error('saída indevida');
      }
      return original(url,options);
    }
    const request=options.body && JSON.parse(options.body);
    if (dest.href===mock.testBootstrap && dest.hostname==='127.0.0.1' && request?.zyApi===1)
      return original(url,options);
    if (dest.host==='api.woovi.com') {
      const path=dest.pathname.slice(8);
      mock.woovi.push(path);
      if (path==='company') return Response.json({company:{name:'Fake'}});
      if (path==='account') return Response.json({accounts:[{isDefault:true,balance:{available:50000}}]});
      if (path==='decode/emv') return Response.json({emv:{transactionAmount:'10.00'}});
      if (path==='charge') {
        const {crc}=await import('/payments/rules.js');
        const amount=(request.value/100).toFixed(2);
        const base=code.slice(0,-4).replace('540510.00','54'+String(amount.length).padStart(2,'0')+amount);
        mock[request.correlationID]=request.value;
        return Response.json({charge:{...request,brCode:base+crc(base)}});
      }
      if (path.startsWith('charge/')) {
        const value=mock[path.slice(7)];
        const paid=value===1?mock.first:mock.rest;
        return Response.json({charge:{value,status:paid?'COMPLETED':'ACTIVE',correlationID:path.slice(7)}});
      }
      if (path==='payment') {
        if (request.autoApprove!==false) throw Error('aprovação automática');
        mock.draft={...request,status:'CREATED'};
        return Response.json({payment:mock.draft});
      }
      if (path==='payment/approve') {
        if (mock.draft.correlationID!==request.correlationID) throw Error('ordem errada');
        mock.draft.status='CONFIRMED';
        return Response.json({payment:mock.draft});
      }
      if (path.startsWith('payment/') && mock.draft?.status==='CREATED') return Response.json({payment:mock.draft});
      if (path.startsWith('payment/')) return Response.json({payment:{status:'CONFIRMED',value:1000,correlationID:path.slice(8)},
        transaction:{value:1000,endToEndId:'E1234567890123456789012345678901'}});
    }
    if (!['forno.celo.org','celo.drpc.org','celo-rpc.publicnode.com'].includes(dest.host)) throw Error('saída indevida');
    const {method,params,id}=request;
    const reply=result=>Response.json({id,result});
    const data={eth_chainId:'0xa4ec',eth_call:mock.balance,eth_gasPrice:'0x2540be400',eth_maxPriorityFeePerGas:'0x1',
      eth_getTransactionCount:'0x'+(1+mock.txs.length).toString(16),eth_estimateGas:'0x30d40',eth_blockNumber:'0x80'};
    if (method in data) return reply(data[method]);
    if (method==='eth_getBlockByNumber') return reply({hash:'0x'+'a'.repeat(64),
      number:params[0]==='finalized'?(mock.hold?'0x10':'0x70'):params[0]});
    if (method==='eth_getTransactionByHash') return reply(mock.chain[params[0]]?.tx||null);
    if (method==='eth_getTransactionReceipt') return reply(mock.chain[params[0]]?.receipt||null);
    if (method==='eth_sendRawTransaction') {
      const {hexToBytes,bytesToHex}=await import('/auth/vendor/hashes/utils.js');
      const {keccak_256}=await import('/auth/vendor/hashes/sha3.js');
      const raw=params[0], hash='0x'+bytesToHex(keccak_256(hexToBytes(raw.slice(2))));
      if (!raw.startsWith('0x7b')) throw Error('tipo de transação');
      const input='0x'+raw.slice(raw.indexOf('a9059cbb'),raw.indexOf('a9059cbb')+200);
      const token='0xceba9300f2b948710d2653dd7b07f33a8b32118c';
      const tx={from:mock.wallet,to:token,hash,input,blockHash:'0x'+'a'.repeat(64),feeCurrency:'0x2f25deb3848c207fc8e0c34035b3ba7fc157602b'};
      const position={blockNumber:'0x60',blockHash:tx.blockHash,transactionIndex:'0x'+mock.txs.length.toString(16)};
      Object.assign(tx,position,{nonce:'0x'+(1+mock.txs.length).toString(16),type:'0x7b',value:'0x0',chainId:'0xa4ec'});
      const receipt={...position,from:tx.from,to:tx.to,transactionHash:hash,status:mock.revert?'0x0':'0x1',logs:[{address:token,...position,transactionHash:hash,
        topics:['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
          '0x'+mock.wallet.slice(2).toLowerCase().padStart(64,'0'),'0x'+input.slice(10,74)],data:'0x'+input.slice(74,138)}]};
      mock.chain[hash]={tx,receipt};
      mock.txs.push(tx);
      if (mock.fail) {mock.fail=false;throw Error('timeout depois da transmissão');}
      return reply(hash);
    }
    throw Error('RPC não esperado');
  };
}
const chrome=await browser(), web=await php();
let a,b;
const screen=t=>t.run("document.querySelector('#screen')?.innerText.slice(-900)");
const assisted=process.argv.includes('--assisted');
async function init() {
  const t=await chrome.tab(web.url,undefined,(assisted?'window.RTCPeerConnection=undefined;':'')+'('+fixture.toString()+')('+JSON.stringify(brcode)+')');
  await panel(t);
  await t.run(`(async()=>{
    const req=q=>new Promise(r=>q.onsuccess=()=>r(q.result));
    const db=await req(indexedDB.open('Zypay2-Accounts:/'));
    const [u]=await req(db.transaction('accounts').objectStore('accounts').getAll());
    mock.wallet=u.wallet.address;
    mock.owner=u.id;
    db.close();
  })()`);
  return t;
}
async function settle(sender,receiver,n) {
  if (n>2) {
    await until(()=>sender.run(`mock.txs.length===${n-2}`),'somente teste publicado',20000);
    await until(()=>sender.run("!!document.querySelector('#orderStatus') && document.getElementById('payError')?.textContent!=='Verificando…'"),'aguardando o outro nó');
    assert.equal(await sender.run('mock.txs.length'),n-2);
    const chain=await sender.run('mock.chain');
    await receiver.run(`Object.assign(mock.chain,${JSON.stringify(chain)})`);
    if (n===3) await Promise.all([refresh(receiver),refresh(sender)]);
    else await refresh(sender);
  }
  await until(()=>sender.run(`mock.txs.length===${n}`),'publicação de todos os envios',20000);
  const chain=await sender.run('mock.chain');
  await receiver.run(`Object.assign(mock.chain,${JSON.stringify(chain)})`);
  await waitFor(sender,'#orderStatus');
  await refresh(sender);
}
async function done(t) {
  await until(()=>t.run(`document.querySelector('#orderStatus')?.textContent==='Concluído'`),'confirmação bilateral',32000);
}
async function lock(t) {
  await t.run(`(()=>{
    const time=Date.now;
    try {Date.now=()=>time()+601000;document.querySelector('#theme').click();}
    finally {Date.now=time;}
  })()`);
  await waitFor(t,'#pass');
  assert.equal(await t.run("!!document.querySelector('#dock,#payPassword,#walletSecret')"),false);
}
async function persisted(t,property) {
  return t.run(`import('./payments/journal.js').then(async m=>{
    const db=await m.journal(mock.owner);
    try {return ${property}} finally {db.close();}
  })`);
}
async function publish(side) {
  await act(b,'navigate|Mercado');
  await waitFor(b,'#marketContent');
  // Identidade com prova de trabalho provisória não media: espera a prova de 24 bits terminar.
  await until(async()=>(await b.run('ZypayP2P.getState().strongWork'))===true && (await a.run('ZypayP2P.getState().strongWork'))===true,'prova de trabalho',300000);
  await act(b,'marketSelect|'+side);
  await waitFor(b,'[data-action="marketSelect|'+side+'"][aria-selected=true]');
  // O motor do mediador pode estar ocupado com uma entrega automática: tenta de novo até abrir a confirmação.
  await until(async()=>{
    if (await b.run("!!document.querySelector('dialog .primary')")) return true;
    await b.run("if(!document.querySelector('form[aria-busy]')){marketQty.value='10';marketPrice.value='5';marketQty.form.requestSubmit()}");
    await pause(1000);
    return b.run("!!document.querySelector('dialog .primary')");
  },'confirmação da oferta',60000);
  await click(b,'dialog .primary');
  // Sem senha de transações, a senha da conta autoriza a mediação automática uma vez.
  await waitFor(b,'#zySecond:not([disabled])');
  await until(()=>b.run("getComputedStyle(document.querySelector('.zy-ask')).display!=='none'"),'senha da mediação');
  assert.equal(await b.run("document.querySelector('.zy-ask label').textContent"),'Senha da conta');
  await b.run("zySecond.value="+JSON.stringify(pass)+";document.querySelector('.zy-ask').requestSubmit()");
  await waitFor(b,'[data-action^=marketCancel]');
  // A própria oferta aparece só na aba do seu tipo.
  const other=side==='Venda'?'Compra':'Venda';
  await act(b,'marketSelect|'+other);
  await waitFor(b,'[data-action="marketSelect|'+other+'"][aria-selected=true]');
  await waitFor(b,'#offerList');
  assert.equal(await b.run("offerList.innerText.includes('Minha oferta de "+side.toLowerCase()+"')"),false);
  await act(b,'marketSelect|'+side);
  await waitFor(b,'[data-action^=marketCancel]');
}
async function maker() {
  await act(b,'navigate|Transferências');
  await waitFor(b,'[data-action^=showOrder]');
  await click(b,'[data-action^=showOrder]');
}
// Um clique: "Transferir" assina com a carteira destravada no login, sem senha nem caixa de
// compartilhamento. Ordens da API continuam com o formulário de autorização.
let signed1click=0;
const sign=async t=>{
  await waitFor(t,'#payPassword,[data-action=autoTransfer]');
  if (await t.run("!!document.getElementById('payPassword')"))
    return submit(t,{payPassword:pass},'[data-submit=authorizePayment]');
  assert.equal(await t.run("!!document.querySelector('[data-action=prepareOrder],#shareCommission,#payPassword')"),false);
  signed1click++;
  await act(t,'autoTransfer');
  await until(()=>t.run(`(()=>{const box=document.querySelector('#zyProcessing');
    return !!box && (box.querySelector('.zy-close').style.display==='' ||
      !/Etapa [12] de/.test(box.querySelector('.zy-step').textContent));})()`),'assinatura automática',90000);
  return '';
};
// Perfis e identidades exclusivos do teste. Só o resumo assinado circula no WebRTC.
async function sendHistory(destination) {
  const {identity}=await (await import('./p2p/store.js')).signingContext();
  const {newIdentity}=await import('./p2p/protocol.js');
  const {digest}=await import('./payments/rules.js');
  const {signed,validateBlock}=await import('./payments/journal.js');
  const {sendDirect}=await import('./p2p/app.js');
  const others=await Promise.all([newIdentity(),newIdentity(),newIdentity()]);
  let previous='0'.repeat(64);
  for (let i=0;i<28;i++) {
    const id=crypto.randomUUID(),other=others[i%3];
    const common={type:'receipt',prev:previous,id,hash:await digest(id)};
    const link=await signed(identity,{...common,node:identity.id,other:other.id});
    const block=[link,await signed(other,{...common,node:other.id,other:identity.id})];
    previous=await validateBlock(block);
    const packet={protocol:'zy-pay-1',action:'block',block};
    if (i<3) {
      const notice=await signed(other,{type:'report',id,node:other.id,other:identity.id,hash:await digest(link.data)});
      await sendDirect(destination,{protocol:'zy-pay-1',action:'report',report:{link,notice,block}});
    }
    if (i===27) {window.sendLast=()=>sendDirect(destination,packet);return;}
    await sendDirect(destination,packet);
  }
}
async function apiScenario(){
  const server=await php();
  async function setup(t){
    // A API só funciona em bootstrap marcado como confiável.
    await click(t,'#settings-tab-3');
    await until(()=>t.run("apiSummary.textContent.includes('confiável')"),'API sem bootstrap confiável');
    assert.equal(await t.run('apiSubmit.disabled'),true);
    await click(t,'#settings-tab-4');
    // Bootstrap local do teste como padrão: o integrador (Node e PHP) precisa alcançá-lo.
    const local=web.url+'p2p/bootstrap.php';
    if (await t.run('ZypayP2P.getState().preferred')!==local) {
      await t.run(`p2pHost.value=${JSON.stringify(local)};p2pHost.dispatchEvent(new Event('input',{bubbles:true}))`);
      await click(t,'#p2pConnect');
      await until(async()=>await t.run('ZypayP2P.getState().preferred')===local,'bootstrap local');
    }
    await waitFor(t,'#trustPreferred');
    if (!await t.run('trustPreferred.checked')) {
      await click(t,'#trustPreferred');
      await waitFor(t,'#trustPassword');
      await submit(t,{trustPassword:pass},'dialog form');
      await waitFor(t,'#trustPreferred:checked:enabled');
    }
    const host=await t.run('ZypayP2P.getState().preferred');
    await click(t,'#settings-tab-3');
    await waitFor(t,'#apiSubmit:enabled');
    assert.equal(await t.run('apiHost.value'),host);
    await submit(t,{apiLogin:pass},'[data-submit=saveApiHost]');
    const key=await t.run('apiCredential.value');
    assert.ok(/^zy2_[a-f0-9]{64}$/.test(key));
    const pipe=await channel(host,key);
    const packet=await pipe.pack('request',crypto.randomUUID(),Date.now(),{action:'saldo',params:{}});
    assert.ok(!JSON.stringify(packet).includes('saldo'));
    await assert.rejects(pipe.open('response',packet));
    await assert.rejects(pipe.open('request',{...packet,id:crypto.randomUUID()}));
    // Integrador com dois endereços: o primeiro fora do ar, o segundo assume o mesmo pedido.
    const client=zypay(t===a?['http://127.0.0.1:9/p2p/bootstrap.php',host]:host,key);
    if (t===b) {
      const phpClient=spawn('php',['-r',String.raw`require 'api/Client.php';
        [$url,$key]=json_decode(stream_get_contents(STDIN),true);
        echo json_encode((new \Zypay\Client($url,$key))->request('saldo'));`],{windowsHide:true});
      let output='',errors='';
      phpClient.stdout.on('data',chunk=>{output+=chunk;});
      phpClient.stderr.on('data',chunk=>{errors+=chunk;});
      phpClient.stdin.end(JSON.stringify([host,key]));
      const [exit]=await once(phpClient,'close');
      assert.equal(exit,0,output+errors);
      assert.equal(JSON.parse(output).centavos,500000);
    }
    return client;
  }
  try {
    const [merchant,payer]=await Promise.all([setup(b),setup(a)]);
    const balance=await payer.saldo();
    assert.equal(balance.centavos,500000);
    const invoice=await merchant.receber(1000,'compra-001');
    assert.ok(invoice.codigo && !invoice.concluida);
    assert.equal((await merchant.receber(1000,'compra-001')).id,invoice.id);
    await assert.rejects(merchant.receber(1001,'compra-001'),e=>e.status===409);
    assert.equal((await payer.consultarCodigo(invoice.codigo)).centavos,1000);
    const order=await payer.pagar(invoice.codigo,'pagamento-001',1000);
    assert.equal(order.status,'aguardando_autorizacao');
    assert.equal(await a.run('mock.txs.length'),0);
    assert.equal((await payer.operacao('pagamento-001')).id,invoice.id);
    await assert.rejects(payer.confirmar(order.id),e=>e.status===409);
    for(const t of [a,b]){
      await act(t,'navigate|Transferências');
      await act(t,'showOrder|'+invoice.id);
    }
    await act(a,'prepareOrder');
    await waitFor(a,'#payPassword,[data-action=autoTransfer]');
    await click(a,'#apiConsent');
    await sign(a);
    assert.equal(await a.run('mock.txs.length'),0);
    assert.equal((await payer.transacao(order.id)).status,'autorizada');
    assert.equal((await payer.confirmar(order.id)).status,'processando');
    await settle(a,b,3);
    await done(a);await done(b);
    assert.equal((await merchant.transacao(order.id)).concluida,true);
    assert.equal((await payer.confirmar(order.id)).status,'concluida');
    assert.equal((await payer.pagar(invoice.codigo,'pagamento-001',1000)).status,'concluida');
    assert.equal((await payer.extrato()).total,1);
    assert.equal(await a.run('mock.txs.length'),3);
    assert.equal(await a.run('parseInt(mock.txs[0].input.slice(74,138),16)'),1);
    assert.deepEqual(chrome.errors,[]);
    console.log('OK API PHP própria e bootstrap externo, cifra, idempotência, saldo, cobrança, autorização e liquidação simulada.');
  } finally {server.close();}
}
// As duas pontas nesta versão: transferir para um contato pelo ID, sem envio de teste,
// com a janela de etapas para quem paga e para quem recebe (em qualquer tela).
async function directScenario() {
  for (const t of [a,b]) await t.run('window.ZYPAY_FORCE_PROBE=false');
  const target=(await b.state()).id;
  await act(b,'navigate|Início');
  await act(a,'navigate|Transferências');
  await act(a,'selectMethod|Zypay');
  await act(a,'transferOptions');
  await act(a,'contactPage');
  await waitFor(a,'#contactId');
  await submit(a,{contactId:'f'.repeat(63),contactValue:'1,00'},'[data-submit=contactTransfer]');
  await until(()=>a.run("document.querySelector('#zyProcessing .zy-title')?.textContent==='Não foi possível concluir'"),'ID inválido recusado');
  assert.match(await a.run("document.querySelector('#zyProcessing .zy-logs textarea').value"),/ID do usuário inválido/);
  assert.doesNotMatch(await a.run("document.querySelector('#zyProcessing .zy-text').textContent"),/ID do usuário inválido/);
  assert.match(await a.run("document.querySelector('#zyProcessing .zy-text').textContent"),/^Usuário não encontrado/);
  await click(a,'#zyProcessing .zy-close');
  await submit(a,{contactId:target,contactValue:'10,00',contactName:'Loja B'},'[data-submit=contactTransfer]');
  await waitFor(a,'[data-action=autoTransfer]');
  assert.doesNotMatch(await screen(a),/0,000001|teste/);
  // Transferência por ID de usuário: quem recebe não vê janela, só a notificação ao concluir.
  await b.run("window.__toasts=[];new MutationObserver(()=>{const t=document.getElementById('visualToast');if(t)window.__toasts.push(t.textContent)}).observe(document.body,{childList:true,subtree:true});window.__pushed=[];Object.defineProperty(window,'Notification',{configurable:true,value:{permission:'granted'}});"+
    "navigator.serviceWorker.ready.then(r=>{r.showNotification=(title,o)=>{window.__pushed.push(title+' | '+o.body);return Promise.resolve();};})");
  await sign(a);
  await settle(a,b,2);
  await done(a);
  await until(()=>a.run("document.querySelector('#zyProcessing .zy-title')?.textContent==='Concluído'"),'envio concluído',60000);
  await until(()=>b.run("window.__toasts.some(t=>/Transferência recebida/.test(t))"),'aviso de recebimento',60000);
  assert.equal(await b.run("!!document.getElementById('zyProcessing')"),false);
  await until(()=>b.run("window.__pushed.some(n=>/Entrada/.test(n))"),'notificação do sistema no recebedor',20000);
  assert.equal(await a.run('mock.txs.length'),2);
  assert.equal(await a.run('parseInt(mock.txs[0].input.slice(74,138),16)')>1,true);
  await click(a,'#zyProcessing .zy-close');
  // Contato salvo com o nome, selecionável na próxima transferência.
  await act(a,'navigate|Transferências');
  await act(a,'selectMethod|Zypay');
  await act(a,'transferOptions');
  await act(a,'contactPage');
  await waitFor(a,'#contactList');
  // Os contatos só aparecem depois da busca.
  assert.doesNotMatch(await a.run('contactList.innerText'),/Loja B/);
  await a.run("(()=>{const i=document.getElementById('contactSearch');i.value='Loja';i.dispatchEvent(new Event('input',{bubbles:true}));})()");
  assert.match(await a.run('contactList.innerText'),/Loja B/);
  await act(a,'contactPick|'+target);
  assert.equal(await a.run('contactId.value'),target);
  // Um destinatário por vez: o escolhido aparece com "Retirar" e a busca some até retirar.
  assert.equal(await a.run("contactChosen.hidden || contactId.hidden===false || !contactFind.hidden"),false);
  assert.match(await a.run('contactChosen.innerText'),/Loja B[\s\S]*Retirar/);
  await act(a,'contactClear');
  assert.equal(await a.run("contactChosen.hidden && !contactId.hidden && !contactFind.hidden && contactId.value===''"),true);
  // Extrato: "Saída" no lugar de "Débito máximo", taxas na lista e sem filtro de moeda.
  await act(a,'navigate|Início');
  await until(()=>a.run("/Zypay · Saída/.test(homeMovements.innerText) && /Taxas:/.test(homeMovements.innerText)"),'extrato com taxas');
  await act(a,'navigate|Extrato');
  assert.equal(await a.run("!!document.querySelector('#filterCurrency')"),false);
  // Extrato numa tela só (dados do PIX/rede, identificação) e comprovante em PDF com o logo.
  // Sem escrow (Zypay direto) não há cartão Contrato (pedido do Luan, 18/12).
  await a.run("document.querySelector('#screen .movement').click()");
  await until(()=>a.run("(t=>/Dados da rede/i.test(t) && !/Caução do mediador/.test(t) && /Identificação/.test(t) && /Valor por unidade USDC/.test(t) && /Carteira de origem/.test(t) && !/Detalhes da negociação/.test(t))(document.getElementById('screen').innerText)"),'extrato numa tela só');
  await a.run("window.pdfs=[];const make=URL.createObjectURL;URL.createObjectURL=b=>{pdfs.push(b);return make(b)};void 0");
  await a.run("document.querySelector('[data-action^=shareMovement]').click()");
  await until(()=>a.run("pdfs.length===1 && pdfs[0].type==='application/pdf' && pdfs[0].size>500"),'comprovante em PDF');
  assert.equal(await a.run("pdfs[0].slice(0,5).text()"),'%PDF-');
  const pdf=await a.run("pdfs[0].arrayBuffer().then(b=>Array.from(new Uint8Array(b),c=>String.fromCharCode(c)).join(''))");
  assert.match(pdf,/\/Subtype \/Image/);
  assert.match(pdf,/Comprovante gerado no aparelho pelo Zypay em \d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}:\d{2}\./);
  assert.doesNotMatch(pdf,/explorador/);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK transferir para contato pelo ID, sem envio de teste, janela só para quem envia, aviso e notificação para quem recebe, contato salvo e taxas no extrato');
}
async function scenario() {
  [a,b]=await Promise.all([init(),init()]);
  if (assisted) {
    await until(async()=> (await a.state()).assisted.includes((await b.state()).id) &&
      (await b.state()).assisted.includes((await a.state()).id),'sessões sem WebRTC');
    for (const t of [a,b]) await t.run("window.paths=[];ZypayP2P.onMessage(m=>paths.push(m.route));void 0");
  } else await until(async()=> (await a.state()).connected.includes((await b.state()).id),'WebRTC');
  if (process.argv.includes('--api')) return apiScenario();
  if (process.argv.includes('--direct')) return directScenario();
  await act(b,'navigate|Transferências');
  await act(b,'selectTab|Receber');
  await act(b,'receivePage|Zypay');
  await submit(b,{receiveValue:'10,00'},'[data-submit=submitReceiveAmount]');
  await waitFor(b,'#receiveCode');
  const code=await b.run('receiveCode.value');
  await act(b,'writeNfc');
  assert.equal(await b.run('mock.tag'),code);
  assert.match(code,/^ZYPAY2\..*\.2000000\.\d+\.1000\.5000000$/);
  const image=await b.run(`(async()=>{
    const img=document.querySelector('img[alt="QR Code"]');await img.decode();
    const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;
    const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
    await import('/payments/vendor/jsqr/jsQR.js');
    return jsQR(ctx.getImageData(0,0,c.width,c.height).data,c.width,c.height)?.data;
  })()`);
  assert.equal(image,code);
  await act(b,'selectTab|Pagar');
  await act(b,'selectMethod|Zypay');
  await act(b,'transferOptions');
  await act(b,'codePage');
  await submit(b,{transferCode:code},'[data-submit=reviewPayment]');
  await refused(b,'/deste nó/','bloqueio de cobrança própria');
  await act(b,'navigate|Transferências');
  await waitFor(b,'[data-action^=showOrder]');
  await click(b,'[data-action^=showOrder]');
  await act(a,'navigate|Transferências');
  await act(a,'selectMethod|Zypay');
  await act(a,'transferOptions');
  await act(a,'codePage');
  await submit(a,{transferCode:'ZYPAY-DEMO-7K29M4'},'[data-submit=reviewPayment]');
  assert.equal(await a.run('!!document.querySelector("#payPassword")'),false);
  await submit(a,{transferCode:code.replace('.2000000.','.1000000.').replace('.1000.5000000','.500.5000000')},'[data-submit=reviewPayment]');
  await refused(a,'/não confirmou/','rejeição de código adulterado');
  await a.run(`(async()=>{
    const {Mesh}=await import('./payments/mesh.js');
    const original=Mesh.prototype.request;
    Mesh.prototype.request=async function(...args){
      const value=await original.apply(this,args);
      if(args[2]==='ack'){Mesh.prototype.request=original;throw Error('ACK interrompido');}
      return value;
    };
  })()`);
  await submit(a,{transferCode:code},'[data-submit=reviewPayment]');
  await refused(a,'/ACK interrompido/','perda de resposta');
  await act(a,'selectTab|Pagar');
  await act(a,'selectMethod|Zypay');
  await act(a,'nfcPage');
  await a.run(`mock.tag=${JSON.stringify(code)}`);
  await act(a,'enableNfc');
  await waitFor(a,'#payPassword,[data-action=autoTransfer]');
  await act(a,'selectTab|Pagar');
  await act(a,'selectMethod|Zypay');
  await act(a,'transferOptions');
  await act(a,'codePage');
  await submit(a,{transferCode:code},'[data-submit=reviewPayment]');
  await waitFor(a,'#payPassword,[data-action=autoTransfer]');
  assert.equal(await a.run('mock.txs.length'),0);
  console.log('OK cobrança própria recusada e retomada depois de perder o ACK e reler o código sem reenviar');
  // Quem recebe vê a janela de processamento assim que o pagador lê o código.
  await until(()=>b.run("document.querySelector('#zyProcessing .zy-title')?.textContent==='Recebendo transferência'"),'janela do recebedor Zypay');
  // Endereço encurtado na tela, inteiro no título e no botão de copiar.
  assert.ok((await a.run("document.querySelector('#screen').innerHTML")).includes(commissionAddress));
  assert.ok((await screen(a)).includes(commissionAddress.slice(0,6)+'…'+commissionAddress.slice(-4)));
  assert.match(await a.run("document.querySelector('#screen').innerText"),/0 nó\(s\) e 1 bootstrap/);
  if (process.argv.includes('--auto')) {
    // Um clique em Transferir: sem senha, janela de processamento e resultado final.
    await waitFor(a,'[data-action=autoTransfer]');
    let copying=true;
    const copy=(async()=>{while(copying){
      const chain=await a.run('mock.chain');
      await b.run(`Object.assign(mock.chain,${JSON.stringify(chain)})`);
      await new Promise(r=>setTimeout(r,500));
    }})();
    await act(a,'autoTransfer');
    await waitFor(a,'#zyProcessing');
    assert.equal(await a.run('!!document.querySelector("#zyProcessing .zy-spin")'),true);
    await until(()=>a.run("document.querySelector('#zyProcessing .zy-title')?.textContent==='Concluído'"),'transferência automática',120000);
    copying=false;await copy;
    assert.equal(await a.run('mock.txs.length'),3);
    await click(a,'#zyProcessing .zy-close');
    await done(a);
    await refresh(b);
    await done(b);
    assert.deepEqual(chrome.errors,[]);
    console.log('OK transferência em um clique: sem senha, processamento e conclusão');
    return;
  }
  if (process.argv.includes('--liquidity')) {
    // Teste de liquidez: só o envio de 0,000001 USDC sai antes de cada nova conferência de saldo.
    const text=t=>t.run("document.querySelector('#screen').innerText");
    await sign(a);
    await until(()=>a.run('mock.txs.length===1'),'teste publicado');
    await a.run("mock.balance='0x10'");
    await refresh(a);
    await until(async()=>(await text(a)).includes('Saldo USDC insuficiente'),'remetente sem saldo após o teste');
    assert.equal(await a.run('mock.txs.length'),1);
    await a.run("mock.balance='0x3b9aca00'");
    await b.run(`Object.assign(mock.chain,${JSON.stringify(await a.run('mock.chain'))});mock.balance='0x10'`);
    await refresh(a);
    await until(()=>persisted(b,"db.state.orders[0].fraud?.reason==='liquidity' && db.state.orders[0].failed==='liquidity'"),
      'fraude de liquidez detectada pelo recebedor');
    await until(async()=>/não confirmou os dados ou o saldo/.test(await text(a)),'recusa do restante');
    assert.equal(await a.run('mock.txs.length'),1);
    assert.ok(await persisted(b,'!!db.state.orders[0].reportedAt && db.state.reports.length===1'));
    await until(()=>persisted(a,'db.state.reports.length===1'),'denúncia automática propagada');
    await refresh(a);
    assert.equal(await a.run('mock.txs.length'),1);
    assert.deepEqual(chrome.errors,[]);
    console.log('OK transferência direta: teste mínimo, saldo conferido de novo, saque após o teste denunciado sem enviar o restante');
    // Prazo de entrega do mediador: só denuncia depois da janela e nunca em ordem concluída ou direta.
    assert.deepEqual(await a.run(`import('/payments/engine.js').then(async m=>{
      const flagged=[],stub={flagFraud:async(o,reason)=>{flagged.push(reason);}},watch=o=>m.Engine.prototype.watchDelivery.call(stub,o);
      const base={kind:'payPix',sender:true,agreement:{data:{}}};
      await watch({...base,confirmedAt:Date.now()-m.deliveryWindow+60000});
      await watch({...base,confirmedAt:Date.now()-m.deliveryWindow});
      await watch({...base,confirmedAt:Date.now()-m.deliveryWindow,done:1});
      await watch({...base,confirmedAt:Date.now()-m.deliveryWindow,fraud:{}});
      await watch({kind:'zypay',agreement:{data:{}},confirmedAt:1});
      await watch({kind:'receivePix',agreement:{data:{}},pixPaidAt:1,pilot:'0x1'});
      return flagged;
    })`),['delivery','delivery']);
    console.log('OK prazo de entrega do mediador com denúncia automática única');
    // Testemunha que vota outra carteira de comissão: negociação recusada e voto enviado como prova.
    assert.deepEqual(await a.run(`(async()=>{
      const [{Engine},{newIdentity},{signed},{digest,commissionAddress},{localRelease}]=await Promise.all([
        import('/payments/engine.js'),import('/p2p/protocol.js'),import('/payments/journal.js'),import('/payments/rules.js'),import('/payments/release.js')]);
      const witness=await newIdentity(),release=await localRelease(),id=crypto.randomUUID();
      const client='a'.repeat(64),provider='b'.repeat(64),challenge=await digest(['zy-vote-1',id,client,provider,'']);
      const vote=await signed(witness,{type:'vote',node:witness.id,id,challenge,at:Date.now(),work:witness.work,
        commission:'0x'+'1'.repeat(40),release});
      const side={commission:commissionAddress,release,server:'',votes:[vote]};
      const punished=[];
      const stub={punish:async list=>punished.push(...(list||[]).map(v=>v.data.node))};
      const error=await Engine.prototype.certify.call(stub,id,client,provider,'zypay',side,{...side,votes:[]}).then(()=>'',e=>e.message);
      return [/carteira/.test(error),punished.length===1 && punished[0]===witness.id];
    })()`),[true,true]);
    console.log('OK testemunha com outra carteira de comissão bloqueia a negociação e vira prova');
    return;
  }
  await a.run('mock.fail=true');
  await sign(a);
  await until(()=>a.run('mock.txs.length===1'),'timeout simulado');
  await refresh(a);
  await settle(a,b,3);
  await done(a);await done(b);
  const txs=await a.run("mock.txs");
  // Transferência direta: teste de 0,000001 USDC, restante e comissão.
  assert.equal(parseInt(txs[0].input.slice(74,138),16),1);
  assert.equal(parseInt(txs[1].input.slice(74,138),16),1983999);
  assert.equal(parseInt(txs[2].input.slice(74,138),16),10000);
  assert.equal('0x'+txs[2].input.slice(34,74),commissionAddress.toLowerCase());
  console.log('OK QR, rejeição de código falso, envio CIP-64, recuperação sem duplicar e duas assinaturas');
  await act(a,'selectTab|Pagar');
  await act(a,'selectMethod|Zypay');
  await act(a,'transferOptions');
  await act(a,'codePage');
  await submit(a,{transferCode:code},'[data-submit=reviewPayment]');
  await refused(a,'/já foi paga/','rejeição de cobrança paga');
  assert.equal(await a.run('mock.txs.length'),3);
  await act(a,'navigate|Transferências');
  await act(a,'selectTab|Receber');
  await act(a,'receivePage|PIX');
  assert.equal(await a.run("receiveValue.form.querySelector('button').disabled"),true);
  await submit(a,{receiveValue:'10'},'[data-submit=submitReceiveAmount]');
  await until(()=>a.run("payError.textContent.includes('Sem liquidez')"),'PIX bloqueado sem oferta');
  await b.run(`import('/integrations/store.js').then(m=>m.accessStore(mock.owner,s=>{
    s.woovi={token:'teste',phase:'connected',checked:Date.now(),revision:crypto.randomUUID()};
  },true))`);
  await publish('Venda');
  await until(()=>a.run("pixAvailability.textContent.includes('Há ofertas')"),'anúncio');
  // Regra de liquidez: 10 USDC a R$ 5 atendem no máximo R$ 50. Acima disso o aviso aparece ao digitar.
  await a.run("receiveValue.value='60';receiveValue.dispatchEvent(new Event('input',{bubbles:true}))");
  await until(()=>a.run("liquidityHint.textContent.includes('acima da liquidez') && liquidityHint.textContent.includes('50,00')"),'aviso de liquidez');
  assert.equal(await a.run("receiveValue.form.querySelector('button').disabled"),true);
  await a.run("receiveValue.value='10';receiveValue.dispatchEvent(new Event('input',{bubbles:true}))");
  assert.match(await a.run('liquidityHint.textContent'),/Liquidez disponível no Mercado: até R\$\s?50,00/);
  assert.equal(await a.run("receiveValue.form.querySelector('button').disabled"),false);
  if (process.argv.includes('--pix-liquidity')) {
    // Sem a etapa de R$ 0,01, o saldo USDC do mediador é conferido antes de existir qualquer PIX.
    await a.run("mock.balance='0x10'");
    await submit(a,{receiveValue:'10'},'[data-submit=submitReceiveAmount]');
    await refused(a,'/não tem saldo|Nenhum mediador/','mediador sem saldo recusado');
    assert.equal(await a.run("!!document.getElementById('receiveCode')"),false);
    assert.equal(await b.run("mock.woovi.filter(x=>x==='charge').length"),0);
    assert.deepEqual(chrome.errors,[]);
    console.log('OK PIX mediado: mediador sem saldo USDC é recusado antes de gerar qualquer cobrança PIX');
    return;
  }
  await submit(a,{receiveValue:'10'},'[data-submit=submitReceiveAmount]');
  await waitFor(a,'#receiveCode');
  // PIX Copia e Cola com o valor total: sem etapa de R$ 0,01 no banco.
  assert.equal(await a.run("import('/payments/rules.js').then(m=>m.pixCode(receiveCode.value).cents)"),1000);
  assert.doesNotMatch(await a.run("document.querySelector('#screen').innerText"),/R\$\s?0,01/);
  await maker();
  // A oferta de 10 USDC atendeu R$ 10 (2 USDC) e continua no Mercado com o resto.
  assert.ok(await persisted(b,"db.state.offers.length===1 && db.state.offers[0].qty===8000000 && !db.state.offers[0].closed"));
  // Prazo encerrado no mediador: sai de "Em andamento" e vira notificação apagável.
  const shift=await persisted(b,"Math.max(...db.state.orders.filter(o=>o.maker && o.kind==='receivePix' && !o.done).map(o=>o.expires))-Date.now()+5000");
  assert.ok(shift>0 && shift<36e5,String(shift));
  // O relógio avança em duas etapas com um toque no meio para não cair no bloqueio por inatividade (10 min).
  let touches=0;
  const touch=async()=>{touches++;await b.cmd('Input.dispatchMouseEvent',{type:'mouseWheel',x:10+touches,y:10+touches,deltaX:0,deltaY:touches%2?1:-1});await new Promise(r=>setTimeout(r,300));};
  await touch();
  await b.run("window.realNow=Date.now;window.shift=0;Date.now=()=>realNow()+shift;shift="+Math.floor(shift/2));
  await touch();
  await b.run("shift="+shift);
  await act(b,'navigate|Notificações');
  await waitFor(b,'#notesDelete');
  assert.match(await b.run('notesList.innerText'),/Venda de USDC no Mercado[\s\S]*Prazo encerrado/);
  assert.equal(await b.run("pendingOrders.innerText.includes('Prazo encerrado')"),false);
  await act(b,'notesDelete');
  assert.doesNotMatch(await b.run('notesList.innerText'),/Prazo encerrado/);
  // Voltar o relógio encerra a sessão (proteção contra relógio que retrocede): entra de novo e segue.
  await b.run("Date.now=realNow");
  await act(b,'navigate|Transferências');
  await waitFor(b,'#pass');
  await signIn(b,'testelocal',pass);
  await waitFor(b,'[data-action="navigate|Transferências"]');
  await act(b,'navigate|Transferências');
  await waitFor(b,'#pendingOrders [data-action^=showOrder]');
  await click(b,'#pendingOrders [data-action^=showOrder]');
  await b.run('mock.rest=true');
  await refresh(b);
  // O mediador pode entregar o USDC logo em seguida, então confere o crédito persistido.
  await until(()=>persisted(b,'db.state.orders[0].credit===true'),'PIX integral recebido pelo mediador');
  await refresh(a);
  await until(()=>a.run("orderStatus.textContent.includes('PIX confirmado')"),'PIX confirmado ao recebedor');
  // Depois do PIX confirmado, o recebedor vê a janela de processamento enquanto cobra o mediador,
  // e o mediador envia o USDC sozinho, sem clicar em Transferir.
  await until(()=>a.run("document.querySelector('#zyProcessing .zy-title')?.textContent==='Recebendo USDC'"),'janela de recebimento');
  await settle(b,a,3);
  await done(a);await done(b);
  await until(()=>a.run("document.querySelector('#zyProcessing .zy-title')?.textContent==='Concluído'"),'recebimento concluído na janela');
  await click(a,'#zyProcessing .zy-close');
  await until(()=>b.run("!!document.querySelector('#visualToast')?.innerText.includes('Negociação concluída no Mercado')"),'aviso de negociação ao mediador');
  assert.equal(await b.run("!!document.querySelector('#visualTools .unread-dot')"),true);
  assert.equal(await b.run('parseInt(mock.txs[0].input.slice(74,138),16)'),1);
  assert.equal(await b.run('parseInt(mock.txs[1].input.slice(74,138),16)'),1999999);
  // Extrato pela ótica de cada um: o mediador vendeu USDC (saída), o cliente recebeu.
  for (const t of [a,b]) await act(t,'navigate|Início');
  await until(()=>b.run("/Venda de USDC no Mercado(?! ·)/.test(homeMovements.innerText)"),'extrato do mediador');
  assert.doesNotMatch(await b.run('homeMovements.innerText'),/Recebimento PIX/);
  await until(()=>a.run("/Recebimento PIX(?! ·)/.test(homeMovements.innerText)"),'extrato do recebedor');
  console.log('OK PIX de entrada via Woovi simulada, comissão e gás assumidos pelo mediador');
  await publish('Compra');
  await act(a,'navigate|Transferências');
  await act(a,'selectMethod|PIX');
  await until(()=>a.run("pixAvailability.textContent.includes('Há ofertas')"),'oferta de compra');
  await act(a,'codePage');
  await submit(a,{transferCode:brcode},'[data-submit=reviewPayment]');
  await submit(a,{},'[data-submit=pixRequest]');
  await waitFor(a,'#payPassword,[data-action=autoTransfer]');
  await sign(a);
  assert.equal(await persisted(a,'db.state.orders[0].txs.length'),1);
  assert.equal(await persisted(a,'db.state.orders[0].hashes.length'),1);
  if (process.argv.includes('--background') || process.argv.includes('--resume')) {
    const initial=await a.run('mock');
    if (process.argv.includes('--resume')) {
      await a.cmd('Page.reload');
      await waitFor(a,'#pass');
      await a.run(`Object.assign(mock,${JSON.stringify(initial)}); void 0`);
      await signIn(a,'testelocal',pass);
      await until(async()=> (await a.state()).connected.includes((await b.state()).id),'reconexão');
      await act(a,'navigate|Transferências');
      await waitFor(a,'[data-action^=showOrder]');
      await click(a,'[data-action^=showOrder]');
      await waitFor(a,'#payPassword,[data-action=autoTransfer]');
      assert.equal(await a.run('mock.txs.length'),4);
      await b.run(`Object.assign(mock.chain,${JSON.stringify(initial.chain)})`);
      await sign(a);
    } else {
      await lock(a);
      await b.run(`Object.assign(mock.chain,${JSON.stringify(initial.chain)})`);
    }
    await until(()=>a.run('mock.txs.length===6'),'assinatura e envio das próximas etapas',34000);
    const chain=await a.run('mock.chain');
    await b.run('mock.hold=true');
    await b.run(`Object.assign(mock.chain,${JSON.stringify(chain)})`);
    await until(()=>persisted(b,'db.state.orders[0].readyPix'),'PIX para autorizar',32000);
    await maker();
  // A oferta publicada é o consentimento: o PIX é autorizado sem aprovação manual
  // e só sai depois da finalização na Celo.
  await until(async()=>{
    await refresh(b);
    await pause(500);
    return b.run("!!document.querySelector('[data-action=cancelQueuedPix]') && !document.querySelector('#payPassword,[data-action=autoTransfer]')");
  },'PIX autorizado sozinho pelo mediador',30000);
    assert.equal(await b.run("mock.woovi.includes('payment')"),false);
    await lock(b);
    await b.run('mock.hold=false');
    await until(()=>b.run("mock.woovi.includes('payment/approve')"),'PIX autorizado com tela bloqueada',32000);
    await until(()=>persisted(b,'db.state.orders[0].done'),'recibo na tela bloqueada',34000);
    assert.equal(await b.run("mock.woovi.filter(p=>p==='payment/approve').length"),1);
    assert.equal(await a.run("mock.txs.length"),6);
    assert.ok(await persisted(b,'db.state.audits.length>=1'));
    assert.deepEqual(chrome.errors,[]);
    console.log('OK assinatura por etapa, continuação '+(process.argv.includes('--resume')?'após reinício':'durante bloqueio')+
      ', finalidade, auditoria da comissão e PIX uma vez com tela bloqueada');
    if (process.argv.includes('--background')) {
      // Sessão do mediador expirada com a oferta ainda aberta: ela continua valendo e aceita
      // uma negociação nova em segundo plano (pedido do Luan, 18/12).
      await signIn(a,'testelocal',pass);
      await act(a,'navigate|Transferências');
      await act(a,'selectMethod|PIX');
      await until(()=>a.run("pixAvailability.textContent.includes('Há ofertas')"),'oferta com o mediador bloqueado');
      await act(a,'codePage');
      await submit(a,{transferCode:brcode},'[data-submit=reviewPayment]');
      // Mesmo código estático do pagamento anterior: confirma "Novo pagamento".
      await a.run("document.querySelector('[data-submit=pixRequest]').requestSubmit()");
      await waitFor(a,'dialog .primary');
      await click(a,'dialog .primary');
      await until(()=>a.run("!!document.querySelector('#payPassword,[data-action=autoTransfer]') || /Entre novamente/.test(document.body.innerText)"),'resposta do mediador bloqueado',40000);
      assert.equal(await a.run("!!document.querySelector('#payPassword,[data-action=autoTransfer]')"),true);
      assert.equal(await b.run("!!document.querySelector('#pass') && !document.querySelector('#dock')"),true);
      console.log('OK oferta segue valendo e aceita negociação nova com a sessão do mediador expirada');
    }
    return;
  }
  if (process.argv.includes('--stop')) {
    await waitFor(a,'[data-action=stopAfterTest]');
    assert.equal(await a.run('mock.txs.length'),4);
    await act(a,'stopAfterTest');
    await click(a,'dialog .primary');
    await until(()=>a.run("orderStatus.textContent.includes('Encerrado após o teste')"),'teste interrompido');
    assert.equal(await a.run('mock.txs.length'),4);
    assert.equal(await b.run("mock.woovi.includes('payment')"),false);
    assert.match(await a.run('orderReputation.innerText'),/0 de 3/);
    assert.deepEqual(chrome.errors,[]);
    console.log('OK encerramento após o teste sem enviar restante, comissão ou PIX');
    return;
  }
  await b.run('mock.hold=true');
  await settle(a,b,6);
  await maker();
  // A oferta publicada é o consentimento: o PIX é autorizado sem aprovação manual
  // e só sai depois da finalização na Celo.
  await until(async()=>{
    await refresh(b);
    await pause(500);
    return b.run("!!document.querySelector('[data-action=cancelQueuedPix]') && !document.querySelector('#payPassword,[data-action=autoTransfer]')");
  },'PIX autorizado sozinho pelo mediador',30000);
  assert.equal(await b.run("mock.woovi.includes('payment')"),false);
  await b.run('mock.hold=false');
  await refresh(b);
  await until(()=>b.run("mock.woovi.some(x=>x.startsWith('payment/'))"),'pagamento PIX');
  await refresh(a);
  await done(a);await done(b);
  assert.equal(await b.run("mock.woovi.filter(x=>x==='payment').length"),1);
  assert.equal(await b.run("mock.woovi.filter(x=>x==='payment/approve').length"),1);
  assert.ok(signed1click>=2,'Zypay e pagador do PIX de saída em um clique; mediadores entregam sozinhos');
  console.log('OK PIX de saída somente após confirmação USDC, autorização, consulta à instituição e recibo bilateral');
  if (assisted) {
    for (const t of [a,b]) {
      assert.equal((await t.state()).connected.length,0);
      assert.deepEqual(await t.run('[...new Set(paths)]'),['assisted']);
    }
    assert.deepEqual(chrome.errors,[]);
    console.log('OK pagamentos e PIX simulados com dois perfis sem WebRTC e bootstrap PHP real');
    return;
  }
  await b.run('mock.revert=true');
  async function tryTransfer() {
    await act(a,'navigate|Transferências');
    await act(a,'selectTab|Receber');
    await act(a,'receivePage|Zypay');
    await submit(a,{receiveValue:'3'},'[data-submit=submitReceiveAmount]');
    await waitFor(a,'#receiveCode');
    await act(b,'navigate|Transferências');
    await act(b,'selectMethod|Zypay');
    await act(b,'transferOptions');
    await act(b,'codePage');
    await submit(b,{transferCode:await a.run('receiveCode.value')},'[data-submit=reviewPayment]');
  }
  for (let i=1;i<=3;i++) {
    await tryTransfer();
    await waitFor(b,'#payPassword,[data-action=autoTransfer]');
    await sign(b);
    await until(()=>b.run("/revertid/.test(orderStatus.textContent)"),'reversão do teste');
    const text=await b.run('orderReputation.innerText');
    assert.ok(text.includes(i+' de 3'),text);
    assert.equal(text.includes('bloqueado localmente'),i===3);
    assert.equal(await b.run('mock.txs.length'),3+i);
  }
  await tryTransfer();
  await refused(b,'/bloqueado/','quarta negociação recusada');
  assert.equal(await b.run("!!document.querySelector('#payPassword')"),false);
  console.log('OK três reversões consecutivas sem comissão, bloqueio a partir da quarta negociação');
  // Sem botão de denúncia: falhas e fraudes são registradas automaticamente.
  await act(a,'navigate|Início');
  await click(a,'.movement');
  // O extrato é uma tela só; a negociação concluída abre por Transferências (mesma ação).
  await a.run("(id=>{const b=document.createElement('button');b.dataset.action='showOrder|'+id;document.getElementById('screen').append(b)})(document.querySelector('[data-action^=shareMovement]').dataset.action.split('|')[1])");
  await click(a,'[data-action^=showOrder]');
  assert.equal(await a.run("!!document.querySelector('[data-action=reportFailure],#caseText')"),false);
  assert.equal(await b.run("!!document.querySelector('[data-action=reportFailure],#caseText')"),false);
  await b.run(`(${sendHistory.toString()})('${(await a.state()).id}')`);
  await until(()=>a.run("orderReputation.innerText.includes('3 de 30 (10%)')"),'taxa de denúncias recebidas por WebRTC');
  assert.match(await a.run('orderReputation.innerText'),/bloqueadas pela taxa/);
  await b.run('sendLast()');
  await until(()=>a.run("orderReputation.innerText.includes('3 de 31')"),'recuperação da reputação');
  assert.doesNotMatch(await a.run('orderReputation.innerText'),/bloquead/);
  console.log('OK bloqueio por reputação com 3 de 30 e desbloqueio ao receber mais um recibo pelo WebRTC');
  await act(a,'navigate|Início');
  await act(a,'navigate|Extrato');
  assert.equal(await a.run("document.querySelectorAll('.movement').length"),3);
  await until(()=>a.run("!!document.querySelector('#visualTools .unread-dot')"),'aviso de notificação não lida');
  await act(a,'navigate|Notificações');
  await waitFor(a,'#notesDelete');
  assert.equal(await a.run("notesList.querySelectorAll('.movement').length"),3);
  assert.equal(await a.run("!!document.querySelector('#visualTools .unread-dot')"),false);
  await act(a,'notesDelete');
  assert.equal(await a.run("notesList.querySelectorAll('.movement').length+!!document.querySelector('#notesDelete')"),0);
  await act(a,'navigate|Início');
  await act(a,'navigate|Notificações');
  assert.equal(await a.run("notesList.querySelectorAll('.movement').length"),0);
  await b.cmd('Page.reload');
  await waitFor(b,'#pass');
  await signIn(b,'testelocal',pass);
  await waitFor(b,'.movement');
  await act(b,'navigate|Notificações');
  await waitFor(b,'#notesList .movement');
  assert.match(await b.run('notesList.innerText'),/Mercado · Negociação concluída/);
  console.log('OK notificações lidas apagadas ao abrir e pelo botão Apagar');
  await b.cmd('Page.reload');
  await waitFor(b,'#pass');
  await signIn(b,'testelocal',pass);
  await waitFor(b,'.movement');
  await click(b,'.movement');
  await act(b,'navigate|Notificações');
  assert.equal(await b.run("notesList.querySelectorAll('.movement').length"),0);
  await act(b,'navigate|Início');
  await click(b,'.movement');
  await click(b,'[data-action^=showOrder]');
  assert.match(await b.run('orderReputation.innerText'),/bloqueado localmente/);
  assert.deepEqual(chrome.errors,[]);
  console.log('OK etiqueta NDEF simulada, uma denúncia sem bloqueio imediato, extrato e persistência após recarga');
}
try {
  await scenario();
} catch(err) {
  console.log(chrome.errors);
  for (const t of [a,b]) if (t) console.log(await screen(t),await t.run('[mock.woovi,mock.txs.length]'));
  throw err;
} finally {await chrome.close();web.close();}
