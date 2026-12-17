// Botão "Testar servidores da Celo" no painel P2P. No teste, os servidores reais são simulados
// no navegador: dois respondem e um falha, e o painel mostra cada um e o veredito.
import assert from 'node:assert/strict';
import { browser, php, until } from './chrome.mjs';
import { panel } from './ui.mjs';

const fake = `{const real=window.fetch;window.fetch=(url,opts)=>{const h=new URL(url,location.href).hostname;
  if(h==='celo-rpc.publicnode.com')return Promise.reject(TypeError('Failed to fetch'));
  if(h==='forno.celo.org'||h==='celo.drpc.org'){const {id,method}=JSON.parse(opts.body);
    return Promise.resolve(new Response(JSON.stringify({jsonrpc:'2.0',id,result:method==='eth_chainId'?'0xa4ec':(h==='forno.celo.org'?'0x100':'0x101')}),{headers:{'Content-Type':'application/json'}}));}
  return real(url,opts);};}`;
const server = await php(), chrome = await browser();
try {
  const t = await chrome.tab(server.url, undefined, fake);
  await panel(t);
  await until(() => t.run("!!document.querySelector('#celoTest')"), 'botão');
  await t.run("document.querySelector('#celoTest').click()");
  const text = await until(async () => {
    const v = await t.run("document.querySelector('#celoResult').textContent");
    return v.includes('servidores') && !v.startsWith('Consultando') && v;
  }, 'resultado');
  console.log(text);
  assert.match(text, /forno\.celo\.org: OK, bloco 256/);
  assert.match(text, /celo\.drpc\.org: OK, bloco 257/);
  assert.match(text, /celo-rpc\.publicnode\.com: ERRO/);
  assert.match(text, /2 de 3 servidores/);
  assert.deepEqual(chrome.errors, []);
  console.log('OK botão de diagnóstico dos servidores da Celo');
} finally { server.close(); await chrome.close(); }
