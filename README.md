# Zypay

Aplicativo P2P de pagamentos, recebimentos e mercado de USDC na rede Celo. A interface apresenta estimativas em reais, com a referência de ofertas válidas e fontes externas. O navegador guarda a conta e a carteira localmente. O PHP usa arquivos temporários e não requer MySQL.

**Versão experimental com integrações de produção.** O código pode movimentar ativos reais. Os testes automatizados simulam liquidação, serviços de pagamento e SMS. Antes de operar com dinheiro, faça revisão independente de segurança e do enquadramento jurídico, valide os provedores e ensaie a recuperação da carteira. Autorizar um bootstrap permite que seu operador leia a credencial Asaas. A liquidação da parte PIX e da parte em USDC ocorre em sistemas diferentes, sem garantia de pagamento da contraparte.

## Instalação

- [Aplicativo completo](downloads/Zypay.zip) e [bootstrap independente](downloads/Zypay-bootstrap.zip). Para instalar somente o servidor, siga [BOOTSTRAP.md](BOOTSTRAP.md).
- Para o aplicativo, extraia a distribuição em uma origem HTTPS exclusiva. PHP 8.1 ou superior, OpenSSL, cURL e diretório temporário privado com escrita. Sirva `index.php` como página inicial. Mantenha os caminhos das subpastas, o conteúdo original dos arquivos e as licenças. Não exponha a pasta de trabalho Git, arquivos de configuração privada nem backups.
- Em Apache, habilite cabeçalhos, tipos MIME e as diretivas do arquivo `.htaccess` ou configure as mesmas proteções no servidor. Em outros servidores, mapeie também `.mjs` para JavaScript e `.webmanifest` para `application/manifest+json`. Uma instalação extraída do ZIP usa o link para o código no GitHub se o Apache tiver mod_rewrite e o próprio ZIP não estiver presente. Para oferecer ambos os downloads localmente, copie os dois ZIPs para `downloads/`.
- Para experimentar em localhost, execute `php -S 127.0.0.1:8080` na pasta extraída e abra `http://127.0.0.1:8080/`. O servidor embutido é apenas para desenvolvimento. Use um navegador atualizado com Web Crypto, Web Locks, IndexedDB e WebRTC.
- A primeira conexão tenta https://app.zypay.com.br/p2p/bootstrap.php e registra automaticamente o bootstrap da instalação como alternativa. No painel P2P, você pode editar a preferência da rede e escolher separadamente o servidor autorizado a acessar o Asaas.
- Após entrar, abra o menu lateral e escolha **Instalar aplicativo**. Apenas a interface verificada fica disponível offline. O navegador pode suspender a execução em segundo plano. Faça e valide um backup antes de limpar dados, trocar de domínio ou desinstalar o aplicativo.

## Documentação

[Contas, recuperação e backups](CONTAS.md) · [Rede P2P](P2P.md) · [Pagamentos e limites](PAGAMENTOS.md) · [Integrações](INTEGRACOES.md) · [API e clientes JS e PHP](API.md)

Consulte os termos de uso e a política de privacidade na página **Sobre o Zypay**. O operador de cada instalação deve identificar o responsável pelo tratamento e os canais de contato, adaptar as informações às suas práticas e avaliar as obrigações locais antes de abrir o serviço ao público. Não envie chaves, documentos ou dados de transações por issues.

## Preparar uma versão

No código-fonte do repositório, use Node.js 24 e PHP no PATH. Testes de navegador usam o Chrome e aceitam o caminho do executável na variável `ZYPAY_BROWSER`. Os testes de Apache foram preparados para XAMPP no Windows.

```sh
node tools/sign-release.mjs
node tests/payment-security.mjs
node tests/payment-rules.mjs
node tests/prices.mjs
node tests/pwa.mjs
node tests/payment-routes.mjs
node tests/account-features.mjs
node tests/payments.mjs --api
node tests/payments.mjs
node tools/package.mjs
node tests/packages.mjs
```

A assinatura valida os bytes da distribuição. A certificação por participantes não estabelece a identidade de um editor nem impede que um grupo coordenado distribua um cliente modificado. Publique o mesmo manifesto nos servidores e clientes. Não refaça a assinatura para instalar uma distribuição já publicada.
