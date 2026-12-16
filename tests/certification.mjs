import assert from 'node:assert/strict';
import { browser,php,until } from './chrome.mjs';

async function checkInBrowser(second) {
  const {collect,certify}=await import('./payments/vote.js');
  const {newIdentity}=await import('./p2p/protocol.js');
  const {signed}=await import('./payments/journal.js');
  const {digest}=await import('./payments/rules.js');
  const {bindWallet,present,verifyInstallation}=await import('./payments/installation.js');
  const {utils}=await import('./auth/vendor/secp256k1/index.js');
  const {addressOf}=await import('./auth/wallet.js');
  const {Engine}=await import('./payments/engine.js');
  const denied=async f=>{try {await f();return false;} catch {return true;}};
  const id=crypto.randomUUID(),owner=window.ZypayP2P.getState().id,other='3'.repeat(64);
  const local=await collect(id,owner,other);
  const offline={...local,server:''};
  const vote=(a,b,tag)=>certify(id,owner,other,'zypay',a,b,tag);
  const voter=await newIdentity();
  const challenge=await digest(['zy-vote-1',id,owner,other,'']);
  const ballot=await signed(voter,{type:'vote',id,node:voter.id,challenge,at:Date.now(),work:voter.work,
    release:local.release,commission:local.commission});
  const single={...offline,votes:[ballot]};
  const secret=utils.randomSecretKey(),wallet=addressOf(secret);
  const binding=await bindWallet(secret);
  const device=await present({binding},id,owner,other);
  secret.fill(0);
  const remote=await verifyInstallation(device,id,owner,other,wallet);
  const rotated='d'.repeat(64),order=crypto.randomUUID();
  const fresh=await present({binding},order,rotated,other);
  const profile={state:{orders:[{peer:owner,remote}]},blocked:new Set([owner]),me:other};
  return {
    one:(await vote(local,local)).external,
    two:(await vote(local,{...local,server:second})).external,
    nodes:(await vote(single,single)).external,
    absent:await denied(()=>vote(offline,offline)),
    mismatch:await denied(()=>vote(local,{...local,release:'0'.repeat(64)})),
    wrongWallet:await denied(()=>vote(local,{...local,commission:wallet})),
    replay:await denied(()=>vote(single,offline,'a'.repeat(64))),
    signature:await denied(()=>vote({...single,votes:[{...ballot,data:{...ballot.data,commission:wallet}}]},offline)),
    device:remote.device===binding.id,
    differentWallet:await denied(()=>verifyInstallation(device,id,owner,other,local.commission)),
    linked:await denied(()=>Engine.prototype.checkPeer.call(profile,fresh,order,rotated,wallet))
  };
}
const [chrome,server,second]=await Promise.all([browser(),php(),php()]);
try {
  const t=await chrome.tab(server.url);
  await until(async()=> (await t.state())?.status==='online','bootstrap');
  const result=await t.run('('+checkInBrowser.toString()+')('+JSON.stringify(second.url+'p2p/bootstrap.php')+')');
  assert.deepEqual(result,{one:1,two:2,nodes:1,absent:true,mismatch:true,wrongWallet:true,replay:true,signature:true,
    device:true,differentWallet:true,linked:true});
  assert.deepEqual(chrome.errors,[]);
  console.log('OK dois bootstraps PHP, testemunha única, sem votos, repetição, versões distintas e vínculo da instalação');
} finally {
  await chrome.close();
  server.close();
  second.close();
}
