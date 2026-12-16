# Hospedar somente o bootstrap do Zypay

1. Use PHP 8.1 ou superior com OpenSSL em um servidor HTTPS. Para integrar Asaas, habilite cURL com certificados atualizados. Instale em uma origem dedicada, sem páginas de terceiros.
2. Copie a pasta `p2p` do ZIP para a raiz pública. Mantenha juntos `bootstrap.php`, `files.php`, `api.php` e `release.json` da mesma versão. Não edite o conteúdo ou as quebras de linha. Não há banco de dados.
3. Permita requisições POST e OPTIONS. Preserve domínio, porta, protocolo e caminho externos nas requisições encaminhadas ao PHP. Configure o diretório temporário do PHP para uso privado, com escrita e bloqueio de arquivos, fora da raiz pública. Use o mesmo armazenamento entre processos que atendem a essa instância.
4. Desative logs de corpos, cabeçalhos sensíveis e erros detalhados para o público. Limite abuso e monitore espaço, falhas e tempo de resposta. O operador recebe a credencial Asaas se alguém confiar neste servidor. Restrinja o acesso administrativo. Para restringir o uso do Asaas, configure `ZYPAY_ASAAS_NODES` com os IDs P2P permitidos separados por vírgulas e `ZYPAY_ASAAS_MAX_CENTS` com o teto por desembolso em centavos. Zero desativa desembolsos.
5. Em Configurações → P2P, salve `https://seu-dominio/p2p/bootstrap.php` e verifique o indicador. A autorização para usar o Asaas é independente. Só marque a confiança se você conhece e aceita quem opera o servidor.

O bootstrap mantém arquivos temporários, processa sinalização, retransmite mensagens cifradas e pode encaminhar operações do Asaas. A carteira e a assinatura permanecem no dispositivo. Para atualizar, instale os quatro arquivos da mesma distribuição juntos. Confira o [repositório](https://github.com/luangcarlos/Zypay) para obter os testes e a documentação.

## HTTPS e proxy reverso

Se a conexão HTTPS terminar antes do PHP, o servidor pode devolver HTTP 403. Primeiro confira se o servidor web informa corretamente o HTTPS ao PHP. Outra opção é configurar as duas variáveis de ambiente seguintes, somente quando o serviço só puder ser acessado por um proxy administrado e confiável.

- `ZYPAY_TLS_PROXIES` recebe os IPs exatos dos proxies que se conectam ao PHP, separados por vírgula.
- `ZYPAY_TLS_HOSTS` recebe os nomes públicos permitidos, separados por vírgula, sem o esquema e com a porta quando não for a padrão.

O proxy deve preservar o Host e o caminho externos, bloquear acessos externos por HTTP e substituir qualquer valor de `X-Forwarded-Proto` pelo protocolo real de entrada. O PHP exige o valor único `https` e confere conjuntamente o IP de origem e o Host. Não configure clientes, redes inteiras ou endereços de terceiros como proxies. Um único IP de proxy pode compartilhar os limites de tráfego da instância.

Para verificar o serviço sem credenciais, use `node tools/check-bootstrap.mjs https://seu-dominio/p2p/bootstrap.php` na raiz do código-fonte. Esse teste compara a URL, a versão dos arquivos e a carteira de comissão e informa se o Asaas está disponível. A prova não substitui uma auditoria do operador do servidor.

Versão experimental. Não há garantia de liquidação ou de restituição.
