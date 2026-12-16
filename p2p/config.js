// Instalação padrão no mesmo diretório do cliente. Adicione réplicas HTTPS aqui.
export const primary = new URL('./bootstrap.php', import.meta.url).href;
export const seeds = ['https://zypay.loan/p2p/bootstrap.php',
  'https://wordpress1797367664840.app.runonflux.io/p2p/bootstrap.php'];
// Origens HTTPS adicionais que podem ser descobertas automaticamente pelos pares.
export const trustedOrigins = [];
export const loopback = host => ['localhost', '127.0.0.1', '[::1]'].includes(host);
export const iceServers = loopback(location.hostname) ? [] : [
  { urls: 'stun:stun.l.google.com:19302' }
];
