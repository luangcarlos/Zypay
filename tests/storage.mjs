import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';

const dir=await mkdtemp(join(tmpdir(),'zypay-storage-'));
const run=async script=>{
  const {stdout}=await promisify(execFile)('php',['-d','sys_temp_dir="'+dir.replaceAll('\\','/')+'"','-r',`
    $_SERVER['SERVER_PORT']=8010;
    function reply($code){throw new RuntimeException("status",$code);}
    function check($ok,$code=400){if(!$ok) reply($code);}
    require 'p2p/files.php';
    check(realpath(sys_get_temp_dir())===realpath($argv[1]));
    ${script}
  `,dir],{windowsHide:true,cwd:fileURLToPath(new URL('../',import.meta.url))});
  return stdout;
};
try {
  const operation=`
    try {segment('payout-ab',function(&$rows){
      check(!isset($rows['id']),409);
      usleep(10000);
      $rows['id']=1;
    });echo 'ok';} catch(RuntimeException $e) {echo $e->getCode();}
  `;
  const results=await Promise.all(Array.from({length:8},()=>run(operation)));
  assert.equal(results.filter(x=>x==='ok').length,1);
  assert.equal(results.filter(x=>x==='409').length,7);
  assert.equal(await run(`
    $path=storageRoot().'payout-ab.json';
    $before=file_get_contents($path);
    mkdir($path.'.new');
    try {
      segment('payout-ab',function(&$rows){$rows['id']=2;});
    } catch(RuntimeException $e){echo $e->getCode();}
    check(file_get_contents($path)===$before);
    rmdir($path.'.new');
    file_put_contents($path,'{');
    ${operation}
    file_put_contents($path,'');
    ${operation}
  `),'503503503');
  console.log('OK oito reservas simultâneas, uma aceita, sete recusadas. Gravação interrompida, arquivo truncado e vazio falham com segurança.');
} finally {
  if (dirname(resolve(dir))===resolve(tmpdir()) && basename(dir).startsWith('zypay-storage-')) {
    await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}
