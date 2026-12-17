# Hospedar somente o bootstrap do Zypay

1. Use PHP 8.1 ou superior com OpenSSL em um servidor HTTPS. Para integrar Asaas, habilite cURL com certificados atualizados. Instale em uma origem dedicada, sem páginas de terceiros.
2. Copie `.htaccess` e a pasta `p2p` do ZIP para a raiz pública. Mantenha juntos `bootstrap.php`, `files.php`, `http.php`, `api.php` e `release.json` da mesma versão. Não edite o conteúdo ou as quebras de linha. Não há banco de dados.
3. Permita requisições POST e OPTIONS. Preserve domínio, porta, protocolo e caminho externos nas requisições encaminhadas ao PHP. Configure o diretório temporário do PHP para uso privado, com escrita e bloqueio de arquivos, fora da raiz pública. Use o mesmo armazenamento entre processos que atendem a essa instância.
4. Desative logs de corpos, cabeçalhos sensíveis e erros detalhados para o público. Limite abuso e monitore espaço, falhas e tempo de resposta. O operador recebe a credencial Asaas se alguém confiar neste servidor. Restrinja o acesso administrativo. Para restringir o uso do Asaas, configure `ZYPAY_ASAAS_NODES` com os IDs P2P permitidos separados por vírgulas e `ZYPAY_ASAAS_MAX_CENTS` com o teto por desembolso em centavos. Zero desativa desembolsos.
5. Em Configurações → P2P, salve `https://seu-dominio/p2p/bootstrap.php` e verifique o indicador. A autorização para usar o Asaas é independente. Só marque a confiança se você conhece e aceita quem opera o servidor.

Para interligar instalações, configure `ZYPAY_BOOTSTRAPS` no ambiente do PHP com até oito URLs HTTPS públicas de outros bootstraps, separadas por vírgulas. Configure também o caminho de volta nos outros servidores. Mantenha as versões e a carteira de comissão compatíveis. O cliente testa os endereços antes de anunciar a presença. Esse anúncio não concede permissão para uso do Asaas. É preciso ao menos um caminho comum de descoberta entre as redes.

O bootstrap mantém arquivos temporários, processa sinalização, retransmite mensagens cifradas e pode encaminhar operações do Asaas. A carteira e a assinatura permanecem no dispositivo. Para atualizar, instale todos os arquivos da mesma distribuição juntos. Confira o [repositório](https://github.com/luangcarlos/Zypay) para obter os testes e a documentação.

## Proteção contra abuso

O PHP aplica estes limites antes de gravar novas presenças. Todos aceitam ajuste por variável de ambiente.

- `ZYPAY_IP_BURST` (120 a cada 5 s) e `ZYPAY_JOIN_BURST` (24 identidades novas por minuto) por IP ou prefixo IPv6 /64.
- `ZYPAY_SUBNET_JOIN_BURST` (96 identidades novas por minuto) por faixa IPv4 /24 ou IPv6 /48, contra criação em massa a partir de um mesmo bloco de rede.
- `ZYPAY_IDS_PER_HOUR` (240 IDs distintos por hora) por IP, contra a troca contínua de identidade. Redes com NAT compartilhado podem precisar de um valor maior.
- `ZYPAY_BOOT_QUORUM` (3). Quantas faixas de rede diferentes precisam relatar outro bootstrap, em 24 horas, para este servidor divulgá-lo aos clientes.
- `ZYPAY_MIN_FREE_MB` (64). Abaixo desse espaço livre, novas presenças, filas e consultas da API recebem HTTP 507, sem afetar as reservas de pagamento existentes.
- `ZYPAY_MAX_LOAD` (desligado). Com um valor, por exemplo o número de núcleos, novas entradas e sondagens recebem HTTP 503 enquanto a carga média do servidor estiver acima dele. Sessões registradas continuam renovando a presença.

Cada remetente ocupa no máximo 16 das 24 vagas de sinalização e 12 das 16 vagas de mensagens da caixa de um destinatário. Esses limites não substituem a proteção de rede do provedor contra DDoS volumétrico.

## HTTPS e proxy reverso

Se a conexão HTTPS terminar antes do PHP, o servidor pode devolver HTTP 403. Primeiro confira se o servidor web informa corretamente o HTTPS ao PHP. Outra opção é configurar as duas variáveis de ambiente seguintes, somente quando o serviço só puder ser acessado por um proxy administrado e confiável.

- `ZYPAY_TLS_PROXIES` recebe os IPs exatos dos proxies que se conectam ao PHP, separados por vírgula.
- `ZYPAY_TLS_HOSTS` recebe os nomes públicos permitidos, separados por vírgula, sem o esquema e com a porta quando não for a padrão.

O proxy deve preservar o Host e o caminho externos, bloquear acessos externos por HTTP e substituir qualquer valor de `X-Forwarded-Proto` pelo protocolo real de entrada. O PHP exige o valor único `https` e confere conjuntamente o IP de origem e o Host. Não configure clientes, redes inteiras ou endereços de terceiros como proxies. Um único IP de proxy pode compartilhar os limites de tráfego da instância.

Para verificar o serviço sem credenciais, use `node tools/check-bootstrap.mjs https://seu-dominio/p2p/bootstrap.php` na raiz do código-fonte. Esse teste compara a URL, a versão dos arquivos e a carteira de comissão e informa se o Asaas está disponível. A prova não substitui uma auditoria do operador do servidor.

Versão experimental. Não há garantia de liquidação ou de restituição.

## Diretórios grandes

Clientes recentes solicitam uma janela de vizinhos. Com grupos habilitados, cada consulta devolve até oito IDs de cada lado da posição do participante no anel do seu grupo. Para ativar o mesmo comportamento em um diretório único, defina `ZYPAY_DIRECTORY_WINDOW=1` no ambiente do PHP. O padrão sem grupos mantém a descoberta completa. Clientes antigos continuam usando páginas. A consulta por ID e a verificação de assinaturas continuam disponíveis nos dois modos.

O limite reduz o tamanho da resposta e o trabalho de descoberta. Todos os processos do mesmo bootstrap precisam enxergar os mesmos arquivos e respeitar seus bloqueios. Distribuir os IDs em grupos não distribui automaticamente o tráfego entre servidores.

O padrão `ZYPAY_DIRECTORY_BITS=0` conserva um diretório. Para uma nova rede com demanda medida, use de 1 a 16 bits para distribuir as presenças em 2 a 65.536 grupos. Com 3 bits, por exemplo, há 8 grupos e até 3 participantes por grupo ligando grupos diferentes. Poucos participantes ou grupos vazios podem interromper essas ligações. Use a menor divisão necessária e mantenha o mesmo valor em todos os processos da instalação.

Alterar a divisão muda a localização de registros temporários. Faça a troca com os clientes parados e sem negociações pendentes. Espere pelo menos 120 segundos após a última requisição para expirar os pedidos anteriores. Preserve os arquivos das reservas PIX. Não compartilhe a mesma URL entre servidores com arquivos e travas independentes. O sistema de arquivos precisa suportar travas e substituições atômicas. Monitore disco e quantidade de arquivos. A divisão do diretório não aumenta por si só a capacidade do servidor.
