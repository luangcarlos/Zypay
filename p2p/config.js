export const primary = 'https://app.zypay.com.br/p2p/bootstrap.php';
export const installation = new URL('./bootstrap.php', import.meta.url).href;
export const seeds = [installation];
// Somente para retirar endereços antigos de preferências, backups e anúncios.
export const retired = value => /^https?:\/\/(?:zypay\.loan|wordpress1797367664840\.app\.runonflux\.io)(?:[:/]|$)/i.test(value);
// Origens HTTPS adicionais que podem ser descobertas automaticamente pelos pares.
export const trustedOrigins = [];
export const loopback = host => ['localhost', '127.0.0.1', '[::1]'].includes(host);
export const iceServers = loopback(location.hostname) ? [] : [
  { urls: 'stun:stun.l.google.com:19302' }
];
