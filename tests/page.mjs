import assert from 'node:assert/strict';
import { browser,php,until } from './chrome.mjs';

async function checkRelease() {
  const {localRelease}=await import('./payments/release.js');
  const id=await localRelease(),fetchFile=window.fetch,clock=Date.now;
  const denied=async()=>{try{await localRelease();return false;}catch{return true;}};
  const outcomes=[];
  let offset=0,mode;
  try {
    Date.now=()=>clock()+offset;
    window.fetch=(url,opts)=>{
      const path=new URL(url,location.href).pathname;
      if (mode==='offline' && path.endsWith('/release.json')) throw new TypeError('offline');
      if (path.endsWith('/auth/wallet.js')) {
        if (mode==='partial') throw new TypeError('leitura interrompida');
        if (mode==='modified') return Promise.resolve(new Response('arquivo adulterado'));
      }
      return fetchFile(url,opts);
    };
    offset+=61000;
    mode='offline';
    outcomes.push(await localRelease()===id);
    offset+=61000;
    mode='partial';
    outcomes.push(await denied());
    mode='offline';
    outcomes.push(await denied());
    mode='online';
    outcomes.push(await localRelease()===id);
    offset+=61000;
    mode='modified';
    outcomes.push(await denied());
    mode='online';
    outcomes.push(await denied());
    return outcomes;
  } finally {
    Date.now=clock;
    window.fetch=fetchFile;
  }
}
const [chrome,web]=await Promise.all([browser(),php()]);
try {
  const tab=await chrome.tab(web.url);
  await until(()=>tab.run("!!document.getElementById('pass')"),'login');
  const result=await tab.run('('+checkRelease.toString()+')()');
  assert.deepEqual(result,Array(6).fill(true));
  console.log('OK queda após verificação, interrupção parcial, nova conferência e bloqueio de arquivos adulterados');
  for(const file of ['index.php','fraudes.html']) {
    const blocked=await tab.run(`new Promise(resolve=>{
      const frame=document.createElement('iframe');
      frame.onload=()=>{
        resolve(!frame.contentWindow.ZypayP2P && !frame.contentDocument.querySelector('input') &&
          frame.contentDocument.body.textContent.includes('Abra o Zypay diretamente'));
        frame.remove();
      };
      frame.src=${JSON.stringify(file)};
      document.body.append(frame);
    })`);
    assert.ok(blocked,file);
  }
  assert.ok(chrome.errors.every(e=>e.includes('O Zypay não permite abertura em frames.')),chrome.errors.join('\n'));
  console.log('OK aplicação e painel público recusam carregamento em iframe antes de iniciar o nó');
  const pub=await chrome.tab(web.url+'fraudes%2Ehtml',tab.browserContextId);
  await until(async()=>!!(await pub.state())?.id,'rede do painel público');
  assert.notEqual((await pub.state()).id,(await tab.state()).id);
  assert.equal(await pub.run("document.getElementById('cases').getAttribute('sandbox')"),'');
  console.log('OK identidade pública independente mesmo com caracteres codificados no endereço');
} finally {await chrome.close();web.close();}
