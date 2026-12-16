import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {commissionAddress} from '../payments/rules.js';

const digest=createHash('sha256').update(readFileSync(new URL('../p2p/release.json',import.meta.url))).digest('hex');
const targets=process.argv.slice(2);
if (!targets.length) throw Error('Informe a URL completa do bootstrap.');
for (const target of targets) {
  try {
    const url=new URL(target);
    if (url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/bootstrap.php') ||
        (url.protocol!=='https:' && !(url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))))
      throw Error('URL inválida.');
    console.log(url.href);
    const probe=randomUUID(),challenge=randomBytes(32).toString('hex');
    for(const signed of [false,true]) {
      const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',
        redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000),
        body:JSON.stringify(signed?{probe,challenge}:{probe})});
      if(!r.ok) throw Error('HTTP '+r.status+(r.status===403?' — confira HTTPS e proxy reverso.':''));
      const data=await r.json();
      if(!data.ok || data.service!=='zypay2-p2p-v2' || data.probe!==probe || data.endpoint!==url.href)
        throw Error('O servidor não confirmou o serviço ou o endereço exato.');
      if(!signed) console.log('Serviço disponível. Suporte ao Asaas',data.asaas===true);
      else {
        if(data.challenge!==challenge || data.release!==digest || data.commission!==commissionAddress)
          throw Error('Desafio, versão ou carteira de comissão divergente.');
        console.log('OK versão e carteira de comissão',digest);
      }
    }
  } catch(err) {process.exitCode=1;console.error(err.message);}
}
