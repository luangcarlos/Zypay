// Executar antes dos módulos que abrem a rede, o armazenamento e a sessão.
// Também protege uma instalação estática sem suporte aos cabeçalhos do Apache.
if (window.top !== window.self) {
  document.body.replaceChildren('Abra o Zypay diretamente em uma nova aba.');
  throw Error('O Zypay não permite abertura em frames.');
}
