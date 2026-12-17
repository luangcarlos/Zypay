// Executa o aplicativo em perfis temporários isolados, sem dependências npm.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function until(test, label, max = 30000) {
  const start = Date.now();
  while (Date.now() - start < max) {
    const result = await test();
    if (result) return result;
    await delay(300);
  }
  throw Error('Tempo esgotado. ' + label);
}

export async function php(port = 0, env = {}) {
  if (!port) {
    const socket = net.createServer();
    socket.listen(0, '127.0.0.1');
    await once(socket, 'listening');
    port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
  }
  const addr = '127.0.0.1:' + port;
  const child = spawn('php', ['-S', addr, '-t', fileURLToPath(new URL('../', import.meta.url))],
    { stdio: 'ignore', windowsHide: true, env: { ...process.env, ...env } });
  const url = 'http://' + addr + '/';
  await until(() => fetch(url).then(r => r.ok).catch(() => false), 'PHP', 8000);
  return { url, port, close: () => { if (!child.killed) child.kill(); } };
}

export async function browser(options=[]) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zy2-test-'));
  const exe = process.env.ZYPAY_BROWSER || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const child = spawn(exe, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', '--user-data-dir=' + dir,...options,'about:blank'], { windowsHide: true, stdio: 'ignore' });
  let ws;
  async function close() {
    // O Edge pode iniciar o perfil em um processo diferente do lançador.
    if(ws?.readyState===WebSocket.OPEN) {
      const stopped=once(ws,'close').catch(()=>{});
      ws.send(JSON.stringify({id:0,method:'Browser.close'}));
      await Promise.race([stopped,delay(2000)]);
    }
    ws?.close();
    if (child.exitCode === null) child.kill();
    const root = path.resolve(os.tmpdir());
    if (path.dirname(path.resolve(dir)) === root && path.basename(dir).startsWith('zy2-test-')) {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    }
  }
  try {
    const [port, route] = await until(() => fs.readFile(path.join(dir, 'DevToolsActivePort'), 'utf8')
      .then(t => t.trim().split(/\r?\n/)).catch(() => null), 'Chrome', 20000);
    ws = new WebSocket('ws://127.0.0.1:' + port + route);
    await once(ws, 'open');
    let seq = 0;
    const pending = new Map(), errors = [];
    ws.onmessage = e => {
      const { id, method, params, result, error } = JSON.parse(e.data);
      if (id && pending.has(id)) {
        const task = pending.get(id);
        pending.delete(id);
        clearTimeout(task.timer);
        if (error) task.reject(Error(error.message));
        else task.resolve(result);
      } else if (method === 'Runtime.exceptionThrown') {
        errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
      }
    };
    function send(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        const id=++seq;
        const timer=setTimeout(()=>{
          pending.delete(id);
          reject(Error('Chrome não respondeu a '+method));
        },35000);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id: seq, method, params, sessionId }));
      });
    }
    async function tab(url, context, init) {
      const browserContextId = context===null ? undefined : context || (await send('Target.createBrowserContext')).browserContextId;
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const cmd = (method, params) => send(method, params, sessionId);
      await cmd('Runtime.enable');
      await cmd('Page.enable');
      async function run(expression) {
        const { result, exceptionDetails } = await cmd('Runtime.evaluate',
          { expression, awaitPromise: true, returnByValue: true });
        if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
      }
      await cmd('Page.addScriptToEvaluateOnNewDocument',{source:"{const localFetch=window.fetch;window.fetch=(url,opts)=>['app.zypay.com.br','zypay.loan','wordpress1797367664840.app.runonflux.io'].includes(new URL(url,location.href).hostname)?Promise.reject(TypeError('Servidor público isolado no teste')):localFetch(url,opts);}"});
      if (init) await cmd('Page.addScriptToEvaluateOnNewDocument', { source: init });
      await cmd('Page.navigate', { url });
      return {
        run, cmd, browserContextId, close: async () => {
          await send('Target.closeTarget',{targetId});
          await until(async()=>!(await send('Target.getTargets')).targetInfos.some(t=>t.targetId===targetId),
            'fechamento da aba',10000);
        },
        state: () => run('window.ZypayP2P?.getState()')
      };
    }
    return { close, tab, errors };
  } catch (e) {
    await close();
    throw e;
  }
}
