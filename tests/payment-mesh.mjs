import { browser, php, until } from './chrome.mjs';
import { panel, submit, click, waitFor } from './ui.mjs';
import assert from 'node:assert/strict';

function fixture() {
  const original=fetch;
  window.fetch=async(url,options)=>{
    if (new URL(url,location.href).host==='api.coinbase.com') return Response.json({data:{currency:'USDC',rates:{BRL:'5'}}});
    if (new URL(url,location.href).origin===location.origin) return original(url,options);
    const {id,method}=JSON.parse(options.body);
    const result={eth_chainId:'0xa4ec',eth_call:'0x5f5e100',eth_gasPrice:'0x2540be400',eth_maxPriorityFeePerGas:'0x1',
      eth_getTransactionCount:'0x0',eth_estimateGas:'0x30d40'}[method];
    if (!['forno.celo.org','celo.drpc.org','celo-rpc.publicnode.com'].includes(new URL(url).host)||!result) throw Error('Serviço bloqueado no teste');
    return Response.json({id,result});
  };
}
const act=(tab,action)=>click(tab,'[data-action="'+action+'"]');
const [web,chrome]=await Promise.all([php(),browser()]);
const tabs=[];
try {
  for (let i=0;i<7;i++) tabs.push(await chrome.tab(web.url,undefined,'('+fixture.toString()+')()'));
  const states=()=>Promise.all(tabs.map(t=>t.state()));
  const all=await until(async()=>{
    const s=await states();
    return s.every(n=>n?.registered===6 && n.connected.length>=4) &&
      s.reduce((a,n)=>a+n.connected.length,0)===34 && s;
  },'sete nós estáveis',90000);
  const ia=all.findIndex((x,i)=>x.connected.length===5 &&
    all.some((y,j)=>i!==j && y.connected.length===5 && !x.connected.includes(y.id)));
  const ib=all.findIndex((y,j)=>ia!==j && y.connected.length===5 && !all[ia].connected.includes(y.id));
  const a=tabs[ia],b=tabs[ib];
  await Promise.all([panel(a),panel(b)]);
  await b.run("window.incoming=[];ZypayP2P.onMessage(m=>incoming.push([m.payload?.action,m.route]));void 0");
  await act(b,'navigate|Transferências');
  await act(b,'selectTab|Receber');
  await act(b,'receivePage|Zypay');
  await submit(b,{receiveValue:'1'},'[data-submit=submitReceiveAmount]');
  await waitFor(b,'#receiveCode');
  const code=await b.run('receiveCode.value');
  await act(a,'navigate|Transferências');
  await act(a,'selectMethod|Zypay');
  await act(a,'transferOptions');
  await act(a,'codePage');
  assert.equal((await a.state()).connected.includes(all[ib].id),false);
  await submit(a,{transferCode:code},'[data-submit=reviewPayment]');
  await waitFor(a,'#payPassword,[data-action=autoTransfer]');
  assert.match(await a.run('document.getElementById("screen").innerText'),
    /[1-5] nó\(s\) e 1 bootstrap/);
  const traffic=await b.run('incoming');
  assert.ok(traffic.some(([action,route])=>action==='open' && route==='direct'));
  assert.ok(traffic.every(([action,route])=>action==='invite'||route==='direct'));
  assert.ok((await states()).every(n=>n.slots<=5));
  assert.deepEqual(chrome.errors,[]);
  console.log('OK malha com sete nós, troca de vizinho, negociação direta sem exceder cinco canais',traffic);
} finally {await chrome.close();web.close();}
