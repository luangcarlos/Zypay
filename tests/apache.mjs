// Instância XAMPP de teste, sem alterar a configuração do serviço do usuário.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { until } from './chrome.mjs';

export async function isolatedApache(env,web=null) {
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const folder = await mkdtemp(path.join(os.tmpdir(), 'zy2-httpd-'));
  const tmp = folder.replaceAll('\\', '/');
  const root = (web ? path.resolve(web.root)+path.sep : fileURLToPath(new URL('../', import.meta.url))).replaceAll('\\', '/');
  const config = tmp + '/httpd.conf';
  await writeFile(config, [
    'ServerRoot "C:/xampp/apache"', 'ServerName 127.0.0.1', 'Listen 127.0.0.1:' + port,
    'PidFile "' + tmp + '/test.pid"', 'ErrorLog "' + tmp + '/errors.log"',
    'LoadModule authz_core_module modules/mod_authz_core.so',
    ...(!web?.minimal?['LoadModule headers_module modules/mod_headers.so']:[]),
    ...(web?['LoadModule mime_module modules/mod_mime.so','LoadModule dir_module modules/mod_dir.so',
      ...(!web.minimal?['LoadModule rewrite_module modules/mod_rewrite.so']:[])]:[]),
    'LoadFile "C:/xampp/php/php8ts.dll"', 'LoadFile "C:/xampp/php/libpq.dll"',
    'LoadFile "C:/xampp/php/libsqlite3.dll"', 'LoadModule php_module "C:/xampp/php/php8apache2_4.dll"',
    'PHPIniDir "C:/xampp/php"', 'DocumentRoot "' + root + '"', 'ThreadsPerChild 32',
    '<Directory />', 'AllowOverride None', 'Require all denied', '</Directory>',
    ...(web?['<Directory "' + root + '">','AllowOverride FileInfo Indexes','Require all granted',
      'Options FollowSymLinks','<FilesMatch "\\.php$">','SetHandler application/x-httpd-php','</FilesMatch>','</Directory>']:
      ['<Directory "' + root + '">', 'AllowOverride FileInfo', '</Directory>',
      '<Directory "' + root + 'p2p">', 'Require all granted', 'SetHandler application/x-httpd-php', '</Directory>'])
  ].join('\n'));
  const child = spawn('C:/xampp/apache/bin/httpd.exe', ['-X', '-f', config],
    { windowsHide: true, env: { ...process.env, ...env, TEMP: folder, TMP: folder }, stdio: ['ignore','ignore','pipe'] });
  let errors = '';
  child.stderr.on('data', data => { errors += data; });
  const url = 'http://127.0.0.1:' + port + '/';
  async function close() {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    if (path.dirname(path.resolve(folder)) === path.resolve(os.tmpdir()) && path.basename(folder).startsWith('zy2-httpd-')) {
      await rm(folder, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
    }
  }
  try {
    await until(async () => {
      if (child.exitCode !== null) throw Error('Falha no Apache');
      if (web) return fetch(url).then(r=>r.ok).catch(()=>false);
      return fetch(url + 'p2p/bootstrap.php').then(r => r.status === 405 &&
        r.headers.get('referrer-policy')==='no-referrer').catch(() => false);
    }, 'Apache', 8000);
    return { url, close };
  } catch (e) {
    console.error(errors, await readFile(tmp + '/errors.log', 'utf8').catch(() => ''));
    await close();
    throw e;
  }
}
