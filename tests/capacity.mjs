// Modelo de ocupação com distribuição uniforme. Não simula tráfego, usuários
// reais, WebRTC, armazenamento em disco ou latência de provedores.
import assert from 'node:assert/strict';
const count=150_000_000,groups=65536,parts=32;
const occupancy=new Uint32Array(groups*parts),sizes=new Uint32Array(groups);
let x=0xd2b1a741;
for(let i=0;i<count;i++) {
  x^=x<<13; x^=x>>>17; x^=x<<5;
  const group=x&65535,part=x>>>27;
  occupancy[group*parts+part]++;
  sizes[group]++;
}
sizes.sort();
const total=occupancy.reduce((a,b)=>a+b,0);
const peak=occupancy.reduce((a,b)=>Math.max(a,b),0);
assert.equal(total,count);
assert.ok(peak<256 && sizes[0]>=16);
console.log('Simulação de distribuição',total,'IDs em',groups,'grupos');
console.log('Mínimo, mediana e máximo por grupo',sizes[0],sizes[groups/2],sizes.at(-1));
console.log('Pico por segmento',peak,'de 256 vagas');
console.log('Somente consultas periódicas a cada 8 s',count/8,'req/s');
