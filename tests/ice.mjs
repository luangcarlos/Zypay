import assert from 'node:assert/strict';
import { browser,php,until } from './chrome.mjs';

// Simula dois navegadores que só divulgam candidatos após transmitir o SDP.
// O PHP e os canais SCTP são reais. O teste não imprime IPs ou dados de sessão.
function lateRoutes(dropCandidate) {
  const original=window.fetch;
  const Native=RTCPeerConnection;
  window.stats={added:0,dropped:0};
  let type,signals=0;
  window.RTCPeerConnection=class extends Native {
    async setLocalDescription(d) {
      type=d.type;
      return super.setLocalDescription(d);
    }
    get localDescription() {
      const d=super.localDescription;
      if (!d) return d;
      return {type:d.type,sdp:d.sdp.replace(/^a=(candidate:.*|end-of-candidates)\r?\n/gm,'')};
    }
    async addIceCandidate(c) {
      await super.addIceCandidate(c);
      stats.added++;
    }
  };
  window.fetch=(url,options)=>{
    // O ICE pode aprender uma rota a partir dos pacotes do outro lado.
    // Para exigir o reenvio, perder o primeiro lote nas duas direções.
    if ((dropCandidate?!!type:type==='answer') && !stats.dropped && options?.body && String(url).endsWith('/bootstrap.php')) {
      const raw=JSON.parse(options.body);
      const request=raw.payload && JSON.parse(atob(raw.payload));
      if (request?.action==='signal' && ++signals===(dropCandidate?2:1)) {
        stats.dropped++;
        return Promise.resolve(Response.json({v:1,ok:true,nonce:request.nonce}));
      }
    }
    return original(url,options);
  };
}
const [server,chrome]=await Promise.all([php(),browser()]);
const dropCandidate=process.argv.includes('--lost-candidate');
try {
  const tabs=await Promise.all([0,1].map(()=>chrome.tab(server.url,undefined,'('+lateRoutes.toString()+')('+dropCandidate+')')));
  const states=()=>Promise.all(tabs.map(t=>t.state()));
  await until(async()=> (await states()).every(s=>s?.connected.length===1),'resposta refeita e ICE tardio',42000);
  const [a,b]=await states();
  assert.deepEqual(a.connected,[b.id]);
  assert.deepEqual(b.connected,[a.id]);
  for (const s of [a,b]) {
    assert.equal(s.assisted.length,0);
    assert.equal(s.onlinePeers.length,1);
  }
  const stats=await Promise.all(tabs.map(t=>t.run('stats')));
  assert.equal(stats[0].dropped+stats[1].dropped,dropCandidate?2:1);
  if(dropCandidate) assert.ok(stats.some(row=>row.added>0));
  else assert.ok(stats.every(row=>row.added>0));
  const route=await tabs[0].run(`ZypayP2P.send('${b.id}',{test:'ice'}).then(r=>r.route)`);
  assert.equal(route,'direct');
  assert.deepEqual(chrome.errors,[]);
  console.log('OK candidatos tardios,',dropCandidate?'primeiro lote ICE perdido,':'primeira resposta perdida,',
    'canal WebRTC direto e entrega sem duplicar vizinhos');
} finally {await chrome.close();server.close();}
