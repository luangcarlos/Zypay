import assert from 'node:assert/strict';
import {request} from 'node:http';
import {php} from './chrome.mjs';

async function test(config,host,protocol,status) {
  const srv=await php(0,config);
  try {
    const probe=crypto.randomUUID();
    const response=await new Promise((resolve,reject)=>{
      const req=request(srv.url+'p2p/bootstrap.php',{method:'POST',headers:{'Content-Type':'application/json',
        'Host':host,'X-Forwarded-Proto':protocol}},res=>{
        let buf='';
        res.on('data',c=>buf+=c);
        res.on('end',()=>resolve({status:res.statusCode,body:buf}));
      });
      req.on('error',reject);
      req.end(JSON.stringify({probe}));
    });
    assert.equal(response.status,status);
    if(status===200) {
      const data=JSON.parse(response.body);
      assert.equal(data.endpoint,'https://'+host+'/p2p/bootstrap.php');
      assert.equal(data.probe,probe);
    }
  } finally {srv.close();}
}
const host='checkout.example.org';
const config={ZYPAY_TLS_PROXIES:'127.0.0.1',ZYPAY_TLS_HOSTS:host};
await test(config,host,'https',200);
await test({...config,ZYPAY_TLS_PROXIES:''},host,'https',403);
await test({...config,ZYPAY_TLS_HOSTS:''},host,'https',403);
await test(config,'other.example.org','https',403);
await test(config,host,'https,http',403);
await test(config,host,'http',403);
console.log('OK TLS por proxy autorizado, validação de origem, host e protocolo externo');
