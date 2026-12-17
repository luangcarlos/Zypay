// Com o app aberto, uma publicação nova fica em espera. O app mostra "Atualizar",
// e o botão troca a versão e recarrega a aba na edição nova.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { browser, until } from './chrome.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zy2-sw-'));
for (const entry of await fs.readdir(root)) if (!['.git','node_modules'].includes(entry))
  await fs.cp(path.join(root, entry), path.join(dir, entry), { recursive: true });
const socket = net.createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
const port = socket.address().port; await new Promise(r => socket.close(r));
const server = spawn('php', ['-S', '127.0.0.1:' + port, '-t', dir], { stdio: 'ignore' });
const url = 'http://127.0.0.1:' + port + '/';
await until(() => fetch(url).then(r => r.ok).catch(() => false), 'PHP', 8000);
const chrome = await browser();
const build = async () => {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(await fs.readFile(path.join(dir, 'p2p/release.json'))).digest('hex');
};
try {
  const t = await chrome.tab(url);
  const first = await build();
  await until(() => t.run("navigator.serviceWorker.controller?.scriptURL||''").then(s => s.includes(first)), 'primeira versão');
  // Publicar outra edição na pasta servida.
  await fs.appendFile(path.join(dir, 'pwa/about.js'), '\n// edição de teste\n');
  execFileSync('node', ['tools/sign-release.mjs'], { cwd: dir, stdio: 'ignore' });
  const second = await build();
  assert.notEqual(first, second);
  // A aba antiga aprende a versão nova da outra parte no servidor, sem o cache do service worker.
  const learned = await t.run(`import('./payments/release.js').then(async m=>{await m.localRelease();
    return [m.compatible('${second}'), await m.learn('${second}'), m.compatible('${second}'), await m.learn('${'0'.repeat(64)}')];})`);
  assert.deepEqual(learned, [false, true, true, false]);
  await t.run('location.reload()');
  await until(() => t.run("[...document.querySelectorAll('[role=status] button')].some(b=>b.textContent==='Atualizar')"), 'aviso de versão nova', 60000);
  // Recarregar sozinho não troca a versão enquanto a aba está aberta.
  assert.ok((await t.run("navigator.serviceWorker.controller.scriptURL")).includes(first));
  await t.run("[...document.querySelectorAll('[role=status] button')].find(b=>b.textContent==='Atualizar').click()");
  await until(() => t.run("navigator.serviceWorker.controller?.scriptURL||''").then(s => s.includes(second)).catch(() => false), 'versão nova ativa', 30000);
  await until(() => t.run("document.readyState==='complete' && !document.querySelector('[role=status] button')").catch(() => false), 'aba recarregada');
  console.log('OK aviso de versão nova e troca pelo botão Atualizar com a aba aberta');
} finally {
  server.kill(); await chrome.close(); await fs.rm(dir, { recursive: true, force: true });
}
