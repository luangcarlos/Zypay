import {localRelease} from '../payments/release.js';

let invitation;
window.addEventListener('beforeinstallprompt',event=>{
  event.preventDefault();
  invitation=event;
});
window.addEventListener('appinstalled',()=>{invitation=null;});

export async function startPWA() {
  if (!isSecureContext || !navigator.serviceWorker) return;
  try {
    const build=await localRelease();
    await navigator.serviceWorker.register(new URL('../service-worker.js?build='+build,import.meta.url),
      {type:'module',updateViaCache:'none'});
  } catch {
    // O navegador pode bloquear o armazenamento ou a instalação em modo privado.
    console.warn('Não foi possível preparar o Zypay para uso offline.');
  }
}

export function browserMode() {
  return !navigator.standalone && !document.referrer.startsWith('android-app://') &&
    !['standalone','minimal-ui','fullscreen','window-controls-overlay'].some(mode=>matchMedia('(display-mode: '+mode+')').matches);
}

export async function installApp(toast) {
  if (!browserMode()) return;
  if (invitation) {
    const event=invitation;
    invitation=null;
    try {await event.prompt();await event.userChoice;return;} catch {}
  }
  const dialog=document.createElement('dialog');
  dialog.className='visual-dialog install-help';
  dialog.setAttribute('aria-labelledby','installTitle');
  dialog.innerHTML=`<h2 id="installTitle">Instalar aplicativo</h2>
    <p>No Android ou computador, abra o menu do navegador e escolha “Instalar Zypay” ou “Adicionar à tela inicial”.</p>
    <p>No iPhone ou iPad, abra no Safari, toque em Compartilhar e selecione “Adicionar à Tela de Início”.</p>
    <p>Se a opção não aparecer, verifique se o aplicativo já está instalado ou abra o site em HTTPS fora do modo privado.</p>
    <button type="button" class="primary">Entendi</button>`;
  dialog.querySelector('button').onclick=()=>dialog.close();
  dialog.onclose=()=>dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
