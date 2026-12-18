import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const app=fileURLToPath(new URL('../',import.meta.url));
const apk=fileURLToPath(new URL('../../apk/',import.meta.url));
const run=(cwd,cmd,...args)=>execFileSync(cmd,args,{cwd,stdio:'inherit',windowsHide:true});
const node=(file,...args)=>run(app,process.execPath,file,...args);
node('tools/sign-release.mjs');
node('tools/package.mjs');
node('../apk/sync-web.mjs');
for (const test of ['packages','protocol','attacks','stability','quiet','dht','index','mesh','balance','celo-check','commission','commission-chain','hardening','payment-rules','rpc-proof','rpc-retry','sw-update','payment-security','auth','account-features',
  'authorization','published','daily-limit','alerts','ice','groups','federation','gossip','pwa','payments'])
  node('tests/'+test+'.mjs');
node('tests/ice.mjs','--lost-candidate');
node('tests/payments.mjs','--assisted');
node('tests/payments.mjs','--api');
if(process.platform==='win32'){
  for(const test of ['hosting','updates','upgrade'])node('tests/'+test+'.mjs');
  node('tests/upgrade.mjs','119b390');
  run(apk,'cmd.exe','/d','/c','gradlew.bat --no-daemon clean assembleDebug');
} else run(apk,'./gradlew','--no-daemon','clean','assembleDebug');
run(apk,process.execPath,'verify.mjs');
node('tests/android.mjs');
const raw=readFileSync(app+'p2p/release.json');
assert.deepEqual(raw,readFileSync(apk+'web/p2p/release.json'));
console.log('Etiqueta das duas distribuições','teste-'+createHash('sha256').update(raw).digest('hex').slice(0,12));
