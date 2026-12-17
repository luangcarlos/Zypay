# Zypay

Aplicativo P2P de pagamentos, recebimentos e mercado de USDC na rede Celo. A interface apresenta estimativas em reais, com a referência de ofertas válidas e fontes externas. O navegador guarda a conta e a carteira localmente. O PHP usa arquivos temporários e não requer MySQL.

**Versão experimental com integrações de produção.** O código pode movimentar ativos reais. Os testes automatizados simulam liquidação, serviços de pagamento e SMS. Antes de operar com dinheiro, faça revisão independente de segurança e do enquadramento jurídico, valide os provedores e ensaie a recuperação da carteira. Autorizar um bootstrap permite que seu operador leia a credencial Asaas. A liquidação da parte PIX e da parte em USDC ocorre em sistemas diferentes, sem garantia de pagamento da contraparte.

## Instalação

- [Aplicativo completo](downloads/Zypay.zip), [bootstrap independente](downloads/Zypay-bootstrap.zip) e [API independente](downloads/Zypay-api.zip). Consulte [BOOTSTRAP.md](BOOTSTRAP.md) e [API.md](API.md).
- Para o aplicativo, extraia a distribuição em uma origem HTTPS exclusiva. PHP 8.1 ou superior, OpenSSL, cURL e diretório temporário privado com escrita. Sirva `index.php` como página inicial. Mantenha os caminhos das subpastas, o conteúdo original dos arquivos e as licenças. Não exponha a pasta de trabalho Git, arquivos de configuração privada nem backups.
- O arquivo `.htaccess` não depende de domínio ou caminho. Em Apache, permita DirectoryIndex, tipos MIME, cabeçalhos e reescrita. Se a hospedagem ignorar esse arquivo, configure os mesmos recursos no servidor. Sirva `.js` como JavaScript e `.webmanifest` como application/manifest+json. Desative a transformação automática de HTML, imagens e scripts. Limpe o cache de entrega após atualizar todos os arquivos juntos, sem apagar os dados locais da carteira.
- O ZIP completo inclui os pacotes menores. Para oferecer o próprio ZIP completo sem redirecionar para o GitHub, coloque uma cópia de `Zypay.zip` em `downloads/`.
- Para experimentar em localhost, execute `php -S 127.0.0.1:8080` na pasta extraída e abra `http://127.0.0.1:8080/`. O servidor embutido é apenas para desenvolvimento. Use um navegador atualizado com Web Crypto, Web Locks, IndexedDB e WebRTC.
- A primeira conexão tenta https://app.zypay.com.br/p2p/bootstrap.php e registra automaticamente o bootstrap da instalação como alternativa. No painel P2P, você pode editar a preferência da rede e escolher separadamente o servidor autorizado a acessar o Asaas.
- Após entrar pelo site, **Instalar aplicativo** baixa o [APK Android](https://github.com/luangcarlos/Zypay-Android) da mesma edição. A instalação exige confirmação no Android. O navegador, o APK e cada domínio usam armazenamentos distintos. Exporte e valide o backup cifrado antes de trocar de aplicativo, domínio, caminho ou dispositivo. Não use duas cópias da mesma identidade P2P simultaneamente.
- O saldo fica oculto inicialmente. A escolha de exibi-lo e a última consulta ficam cifradas por carteira. Sem conexão, os valores salvos servem apenas para consulta. O sistema pode suspender a execução em segundo plano.

## Atualizar sem misturar edições

Extraia o ZIP completo em uma pasta de preparação. Publique a pasta de uma vez, mantendo a URL e o caminho de acesso. Se a hospedagem só permitir cópia gradual, envie primeiro os arquivos e `pwa/client.bin` e por último `p2p/release.json`. Mantenha o mesmo manifesto nos bootstraps. Não sobrescreva o conteúdo de um pacote com arquivos avulsos de outro commit. Invalide apenas o cache da hospedagem ou CDN. Feche e reabra as abas para ativar uma atualização pendente. Não limpe o armazenamento do navegador.

Em HTTPS, o service worker valida a assinatura do manifesto e os hashes do cliente antes de trocar a edição local. Quando o pacote está ausente ou inválido, tenta a distribuição de arquivos individuais completa. Se ambos falharem, a edição válida anterior permanece ativa. Uma primeira instalação sem nenhum conjunto válido exige a correção do servidor. O arquivo `.htaccess` depende dos módulos e das permissões do servidor. O pacote não substitui HTTPS nem dispensa PHP para os serviços. Para conferir a publicação, use `node tools/check-host.mjs https://app.zypay.com.br/` no checkout da edição publicada.

## Documentação

[Contas, recuperação e backups](CONTAS.md) · [Rede P2P](P2P.md) · [Pagamentos e limites](PAGAMENTOS.md) · [Integrações](INTEGRACOES.md) · [API e clientes JS e PHP](API.md)

Consulte os termos de uso e a política de privacidade na página **Sobre o Zypay**. O operador de cada instalação deve identificar o responsável pelo tratamento e os canais de contato, adaptar as informações às suas práticas e avaliar as obrigações locais antes de abrir o serviço ao público. Não envie chaves, documentos ou dados de transações por issues.

## Preparar uma versão

No código-fonte do repositório, use Node.js 24 e PHP no PATH. Testes de navegador usam o Chrome e aceitam o caminho do executável na variável `ZYPAY_BROWSER`. Os testes de Apache foram preparados para XAMPP no Windows.

Para atualizar as duas plataformas, mantenha os repositórios irmãos nas pastas `app` e `apk`, prepare as dependências Android conforme o README do APK e execute `node tools/sync.mjs`. O comando interrompe a preparação se os testes, a assinatura do APK ou a comparação dos manifestos falhar. Publique os dois commits com a mesma etiqueta `teste-` seguida dos 12 primeiros dígitos do SHA-256 de `p2p/release.json`. Anexe `Zypay.apk` à versão Android e somente os três ZIPs à versão web. Publique o APK antes de disponibilizar o site.

Para preparar só a distribuição web e conferir seus testes de forma independente, execute os comandos abaixo.

```sh
node tools/sign-release.mjs
node tools/package.mjs
node tests/updates.mjs
node tests/upgrade.mjs
node tests/payment-security.mjs
node tests/payment-rules.mjs
node tests/prices.mjs
node tests/pwa.mjs
node tests/payment-routes.mjs
node tests/account-features.mjs
node tests/payments.mjs --api
node tests/payments.mjs
node tests/packages.mjs
```

A assinatura valida os bytes da distribuição. A certificação por participantes não estabelece a identidade de um editor nem impede que um grupo coordenado distribua um cliente modificado. Publique o mesmo manifesto nos servidores e clientes. Não refaça a assinatura para instalar uma distribuição já publicada.
