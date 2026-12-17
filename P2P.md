# Rede P2P do Zypay2

Abra [o aplicativo no XAMPP](http://localhost/Zypay2/app/) com o Apache ativo. A rede inicia junto com a página e acompanha a navegação interna. Os controles ficam em **Configurações → P2P**. Para testar entre dois nós na mesma máquina, use perfis diferentes do navegador. Abas do mesmo perfil e origem compartilham a identidade e as conexões via Web Locks e BroadcastChannel.

## Votos e página pública

Para votar, publique juntos `p2p/bootstrap.php`, `p2p/files.php`, `p2p/http.php`, `p2p/api.php` e o mesmo `p2p/release.json` distribuído aos clientes. O bootstrap verifica os hashes de seus quatro arquivos PHP antes de responder ao desafio de versão e comissão. Os clientes conferem a resposta diretamente por HTTPS, admitindo HTTP somente em loopback para testes. A autorização específica do Asaas fica em **Configurações → P2P** e independe do voto do bootstrap.

O cliente exige uma autorização assinada por conta para cada URL utilizada pelo Asaas. Confirme novamente endereços que tinham apenas uma marcação antiga e salve as credenciais como descrito em [Integrações](INTEGRACOES.md). A descoberta de um servidor na malha nunca autoriza o envio da chave.

Para oferecer [a lista pública de denúncias](fraudes.html), hospede a distribuição web completa no mesmo diretório de instalação. A página participa da malha sem pedir credenciais. Não há arquivo de dados de denúncias no servidor. Veja [Pagamentos](PAGAMENTOS.md) para os critérios de publicação e de votação.

## Operação

- **Endereços bootstrap encontrados** conta os endereços registrados, incluindo o local e os descobertos. A disponibilidade do servidor atual aparece no indicador acima.
- **Nós registrados** conta IDs de terceiros verificados, inclusive os que já saíram. **Nós conectados** conta pares distintos com WebRTC aberto ou sessão cifrada via bootstrap confirmada pelo outro nó. O recebimento de um anúncio ou de uma resposta HTTP não confirma uma conexão.
- Edite **Endereço do bootstrap padrão** e clique em **Salvar padrão e conectar**. A preferência fica no IndexedDB mesmo quando o serviço está fora do ar. A preferência inicial é https://app.zypay.com.br/p2p/bootstrap.php. O bootstrap da própria instalação entra automaticamente como alternativa, inclusive em subdiretórios. A conexão P2P usa servidores alternativos, mas a credencial do Asaas permanece vinculada ao servidor autorizado ao salvá-la. Em caso de falha, ele usa outro servidor conhecido e verifica o retorno do padrão a cada 15 segundos, na próxima consulta. **Desconectar bootstrap** pausa a reconexão automática até a próxima conexão manual ou reinicialização da rede. Os canais abertos continuam disponíveis.
- **Enviar mensagem de teste** usa até cinco destinatários ativos, priorizando vizinhos diretos. Quando há um bootstrap conectado e um destinatário conhecido com presença recente, o botão funciona inclusive com zero canais WebRTC. Compare o identificador do teste nos logs. Cada recibo indica o nó e a rota da primeira entrega.
- O IndexedDB guarda as chaves privadas não exportáveis, o diretório histórico, os endereços, o servidor padrão escolhido e até 300 linhas de log. Limpar os dados do site remove essa identidade. Ela identifica a instalação no navegador e independe da conta ou carteira.
- A execução continua em segundo plano enquanto o navegador mantiver a página em execução. Ao encerrar ou congelar a aba responsável, uma outra aba disponível pode assumir. Ao retomar, o aplicativo volta a procurar os pares. O sistema operacional pode suspender todas as abas. [Ciclo de vida das páginas](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)

## Configuração

O PHP requer versão 8.1 ou posterior, OpenSSL e escrita em um diretório temporário privado fora da raiz pública. Para ter redundância, extraia o pacote Zypay-bootstrap.zip em outro servidor HTTPS preservando a pasta p2p e adicione a URL pelo painel P2P. Atualize todos os scripts em conjunto. A nova prova de trabalho muda os anúncios assinados. O navegador preserva as chaves existentes e prepara a prova no primeiro uso da versão nova.

Use HTTPS com certificado válido fora de localhost. Para o PHP validar o destino assinado, o host, o caminho e o esquema que ele recebe devem corresponder à URL externa. Em proxy reverso, configure esses dados no servidor confiável. O cliente recusa redirecionamentos, credenciais na URL e parâmetros de consulta. HTTP só é aceito para desenvolvimento em loopback.

Quando ambos os nós usam bootstraps em loopback, a conexão usa candidatos ICE locais. Para rotas públicas, inclusive a partir de localhost, o navegador consulta os serviços STUN do Google e da Cloudflare. A troca de mensagens funciona sem TURN. Quando o navegador ou a rede impede o WebRTC, o PHP entrega os envelopes por meio das consultas periódicas. Atualize o cliente e todas as cópias de `bootstrap.php` em conjunto para habilitar essa rota.

## Entrega de mensagens

1. **WebRTC direto** (`direct`). Se há canal aberto para o destinatário, o remetente envia por ele e espera quatro vezes a latência de ida e volta medida, entre 0,9 e 4 segundos.
2. **Retransmissão P2P** (`peer`). Sem canal ou sem recibo, o remetente tenta os outros vizinhos e aguarda por até 2,5 segundos. Cada intermediário encaminha o mesmo envelope uma vez, preferindo um canal para o destino. O limite é de quatro intermediários.
3. **Bootstrap PHP** (`bootstrap`). Se as rotas anteriores estiverem indisponíveis ou sem confirmação, o remetente envia o envelope ao servidor anunciado pelo destino. O cliente faz até duas tentativas, consultando o endereço mais recente. Os dois nós podem estar registrados em servidores diferentes.

As três rotas usam criptografia de ponta a ponta. O recibo também é cifrado e vinculado ao ID da mensagem. O remetente só confirma a entrega quando recebe esse recibo do destinatário. O IndexedDB guarda os metadados de até 32.768 entregas recentes para reconhecer repetições durante 24 horas e 90 segundos.

Antes de transmitir, o remetente grava a mensagem cifrada no IndexedDB com uma chave AES-GCM local não exportável. A fila comporta 128 itens, com até 32 envios simultâneos. A aba responsável retoma os pendentes com o mesmo ID após queda, recarga ou reabertura. O intervalo de novas tentativas cresce de 10 segundos até 5 minutos. Os itens saem da fila com o recibo ou após 24 horas. A limpeza ocorre com o aplicativo em execução. Limpar os dados do site elimina também os envios pendentes.

Uma falha por falta de recibo deixa a entrega incerta. A mensagem pode continuar na fila. Uma nova chamada de envio cria outro ID. O recibo confirma apenas a recepção pelo cliente. Para ordens ou pagamentos, a aplicação deve verificar autorização, validade e unicidade com um identificador de operação próprio e confirmar o resultado separadamente.

### API do navegador

Registre o receptor durante a inicialização. Cada aba com um ouvinte recebe o evento. Os testes do painel usam o mesmo transporte e aparecem somente nos logs.

```js
const cancelar = ZypayP2P.onMessage(({ id, from, route, payload }) => {
  // Validar o conteúdo e a autorização do remetente antes de usá-lo.
});

// Quando houver um destinatário ativo, enviar até 8 KiB de JSON em UTF-8.
const [destino] = ZypayP2P.getState().active;
if (destino) {
  try {
    const recibo = await ZypayP2P.send(destino, { tipo: 'consulta', versao: 1 });
    console.log(recibo.id, recibo.to, recibo.route);
  } catch (erro) {
    console.warn(erro.message);
  }
}
// Chamar cancelar() ao remover o receptor.
```

`active` lista os IDs com presença recente ou canal ativo. `connected` lista só os canais diretos. `assisted` lista as sessões cifradas confirmadas pelo bootstrap e `onlinePeers` reúne os dois grupos sem repetição. A rota do recibo representa a primeira entrega observada pelo destino, mesmo quando o recibo de volta passou por outro caminho.

O campo `pending` de `getState()` conta envios pendentes. `quality` traz latência média de ida e volta em milissegundos (`rtt`), pontuação e horário de atualização. `checkedBootstraps` contém apenas os serviços com verificação recente.

## Proteção e escolha dos vizinhos

- **Admissão.** A identidade nasce com uma prova provisória de 12 bits (`zy2-work-v1`), imediata, e 20 segundos depois calcula em segundo plano a prova definitiva de 24 bits (`zy2-work-v2`, cerca de 16,7 milhões de SHA-256), num único Web Worker que descansa metade do tempo para não disputar CPU com a página. Medimos cerca de 2 milhões de hashes por segundo por núcleo no V8 de computador; em celulares o tempo é maior. O PHP e os pares conferem com um único hash. Enquanto a prova é provisória, a identidade conta como fraca: ocupa no máximo duas vagas preferidas e pesa menos como testemunha. Depois que todos os clientes atualizarem, defina `ZYPAY_STRONG_WORK=1` nos bootstraps para recusar a prova de 12 bits. Uma GPU ainda calcula centenas de provas de 24 bits por segundo: a prova encarece a criação em massa, e as cotas, a atestação e a idade completam a defesa.
- **Cotas.** Antes da verificação criptográfica, o PHP limita cada IP ou prefixo IPv6 /64 a uma reserva de 120 requisições, recomposta em 5 segundos. A reserva de novas identidades é 24 por minuto. Ajuste as variáveis de ambiente `ZYPAY_IP_BURST` e `ZYPAY_JOIN_BURST` para redes compartilhadas. Por identidade, a reserva é de 48 requisições a cada 10 segundos. A reposição é contínua. O servidor responde com HTTP 429 quando a cota se esgota. Em proxy reverso, configure o servidor para preencher `REMOTE_ADDR` com a origem real usando apenas proxies confiáveis.
- **Bootstraps.** O cliente aceita a origem do aplicativo, URLs configuradas em `seeds`, endereços escolhidos manualmente e origens HTTPS autorizadas em `trustedOrigins`. Em loopback, também permite outras portas no mesmo nome, esquema e caminho. Antes de enviar dados assinados, exige que o serviço devolva um desafio aleatório, o endereço correto e a identificação do protocolo. A validação vale cinco minutos. Ela comprova compatibilidade. A confiança no operador depende da configuração e do HTTPS. Esta abordagem segue as recomendações de [destinos permitidos da OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).
- **Atestação contra Eclipse.** Um anúncio recebido apenas de outro nó não entra no anel enquanto o bootstrap estiver online. O cliente consulta o bootstrap declarado no anúncio (até 20 consultas por minuto) e só considera a identidade ativa depois da confirmação, válida por 5 minutos. Anúncios entregues pelo próprio bootstrap já contam como confirmados. Sem bootstrap disponível, a malha continua com os anúncios recentes.
- **Diversidade de vizinhos.** O dispositivo guarda a data em que viu cada identidade pela primeira vez (até 8.192). Identidades jovens (menos de 30 minutos) ou anunciadas por bootstraps divulgados pela rede ocupam no máximo duas das cinco vagas preferidas quando há alternativas antigas. Até dois vizinhos antigos e estáveis, abertos há mais de 10 minutos, ficam salvos como âncoras e voltam a ser preferidos após reinícios. Em redes novas, onde todos são jovens, o anel original não muda.
- **Cotas por vizinho.** Cada canal tem reservas próprias para verificar anúncios (256, mais 32 por segundo), aceitar identidades nunca vistas (512, mais 4 por segundo), encaminhar pacotes de terceiros (48, mais 12 por segundo) e anunciar bootstraps desconhecidos (4 por minuto). As tabelas de deduplicação descartam os registros mais antigos em vez de parar o roteamento quando enchem.
- **Reputação.** Somente medições locais entram na pontuação. Cada canal mede a latência a cada 15 segundos. Respostas válidas melhoram a nota, falhas a reduzem e violações podem isolar o par por um minuto. Na reincidência, o isolamento passa para 5, 25 e 125 minutos. Os últimos 512 registros são persistidos. A escolha de substitutos, retransmissores e servidores alternativos prioriza histórico e latência sem desfazer a vizinhança principal do anel.

## Bootstraps divulgados pela rede

Quem hospeda um bootstrap próprio salva o endereço em **Configurações → P2P**. O nó continua conhecendo o bootstrap padrão e os demais endereços salvos. Ao abrir canais, ele informa o novo servidor aos vizinhos, que repassam o endereço depois de verificá-lo. Cada nó sonda no máximo um endereço desconhecido a cada 20 segundos, exige o desafio aleatório, a mesma versão assinada e a mesma carteira de comissão, e guarda até 32 servidores divulgados, no máximo 2 por domínio. Um endereço incompatível fica bloqueado por uma hora e três falhas seguidas o retiram da lista. Servidores divulgados servem para descoberta, sinalização e mensagens cifradas. Eles nunca ficam elegíveis para a credencial do Asaas, que continua exigindo a confirmação do usuário.

## Estabilidade das conexões

Quando a rota de um canal WebRTC já aberto falha, o nó de menor ID faz um reinício ICE pela sinalização cifrada, sem fechar o canal de dados. O outro lado responde uma vez e repete a mesma resposta se a oferta chegar de novo. O canal só é descartado se a rota não voltar em 20 segundos. O nó de maior ID espera a oferta do outro lado por até 9 segundos antes de iniciar a negociação.

## Funcionamento e escala

A sessão usa POSTs assinados. O intervalo normal é de aproximadamente 3 segundos e passa para 8 a 8,8 segundos ao detectar pelo menos 512 outros participantes. Com 3 ou mais canais WebRTC prontos e nenhuma negociação, mensagem pendente ou sessão assistida, o nó entra no modo silencioso e sincroniza a cada 30 a 33 segundos (fase 1 do plano de escala). No teste `node tests/quiet.mjs`, a sincronização caiu de cerca de 19 para menos de 2 consultas por minuto por nó conectado. O plano de escala para redes muito grandes está no documento de escalabilidade do projeto. Durante a leitura inicial e com envios pendentes, o intervalo diminui. Há uma sessão registrada de cada vez. Consultas pontuais a outros diretórios ajudam a reunir grupos em servidores distintos. Após uma falha, o cliente alterna os endereços e aumenta a espera até aproximadamente 30 segundos se todos estiverem indisponíveis.

Por padrão, o PHP distribui os IDs em 32 segmentos JSON independentes, criados conforme necessário, com travas por arquivo. A posição depende do prefixo do ID. Cada segmento admite 256 presenças. O teto matemático é 8.192, mas a distribuição pode encher um segmento antes e a capacidade real depende do disco, CPU, tráfego e concorrência. Um segmento cheio devolve HTTP 503 para uma nova entrada e o cliente tenta outra instância conhecida. Configure réplicas para ter essa opção. Cada servidor mantém seu próprio diretório temporário.

A opção `ZYPAY_DIRECTORY_BITS` de [BOOTSTRAP.md](BOOTSTRAP.md) cria diretórios menores no mesmo serviço. Os últimos bits do ID selecionam o grupo e os primeiros selecionam o segmento. Cada um dos primeiros B IDs de um grupo procura o de mesma posição no grupo com o bit correspondente invertido. Essas pontes ocupam uma das cinco vagas. Uma busca assinada por ID permite convidar uma contraparte de outro grupo. Os registros de presença e as respostas passam pelas mesmas verificações de assinatura. A carteira da comissão e as permissões do Asaas não dependem dos grupos.

O teste `node tests/groups.mjs` verifica a descoberta, as pontes, as mensagens entre grupos e dois clientes em WebRTC. `node tests/storage.mjs` simula reservas concorrentes e interrupções de escrita. O total de grupos não é uma garantia de capacidade. Por exemplo, 150 milhões de clientes ativos consultando uma vez a cada 8 segundos exigiriam pelo menos 18,75 milhões de consultas por segundo, antes de retransmissão, negociação ou chamadas de API. O teste local mede uma única instalação.

O diretório usa páginas de até 128 IDs, ordenadas por ID. Após o primeiro ciclo, só os anúncios alterados precisam incluir novamente chaves e assinaturas. A lista completa anterior permanece válida enquanto o cliente lê o ciclo seguinte. Nas consultas rápidas durante uma negociação, o cliente pode renovar a presença e receber envelopes sem solicitar outra página. A presença no PHP vence em 75 segundos, o que cobre o modo silencioso com folga para uma consulta perdida. Filas e limites de requisições são segmentados separadamente. Cada caixa admite 24 sinais e 16 envelopes de mensagens e recibos. Os envelopes ficam no servidor por até 30 segundos com janela de aceitação de 45 segundos no cliente. A limpeza dos arquivos é feita sob demanda. Mantenha os relógios sincronizados.

Cada ID deriva da chave pública de assinatura por SHA-256. Os anúncios de presença vinculam a chave de troca e o endereço à identidade por ECDSA P-256. O cliente usa ECDH, HKDF e AES-GCM, com chaves diferentes por direção e por finalidade (sinalização ou mensagens). Os intermediários veem metadados como os IDs de origem e destino, tamanho e horário. O bootstrap também vê o IP do cliente. Os [canais WebRTC usam DTLS](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels#security). Os IDs e endereços são compartilhados com a rede. Assinaturas comprovam controle da chave, sem atestar a confiabilidade do participante.

Ao abrir um canal, o nó envia o histórico em lotes. O cliente compartilha novidades e evita repetir cada renovação que o mesmo servidor já distribui. Para anúncios externos, a validade de presença é 80 segundos. Para o servidor local, o tempo considera também o número de páginas. Para negociar com um par, o cliente usa primeiro um canal direto com ele, se houver. Senão, encaminha a sinalização cifrada ao servidor anunciado pelo par e toca a campainha: um aviso sem conteúdo, repassado pela malha por até 3 saltos, que faz o destino consultar o próprio bootstrap na hora, no máximo uma vez a cada 2 segundos. Mensagens deixadas na caixa postal também tocam a campainha. O repasse tem cota por vizinho e deduplicação. Se a entrega ao servidor falhar, a sinalização vai pelos canais existentes com limite de saltos e deduplicação. Quando todos os nós estão em modo silencioso, um nó recém-chegado pode esperar até uma sincronização (cerca de 30 segundos) pelo primeiro canal WebRTC; até lá ele usa a sessão cifrada pelo bootstrap.

Até seis participantes ativos, o objetivo é ligar cada par. A partir de sete, a ordenação dos IDs define dois vizinhos de cada lado e, quando possível, um quinto par. A rede procura substitutos entre os demais ativos quando há falha. A meta de três a cinco canais depende de disponibilidade, vagas recíprocas e conectividade ICE. Durante a formação da rede e a recuperação de falhas, o número pode cair temporariamente.

## DHT (fase 2 do plano de escala)

`p2p/dht.js` implementa a tabela Kademlia (IDs de 256 bits, distância XOR, baldes de 20 contatos, no máximo 2 por bootstrap em cada balde, preferência por contatos antigos com reserva) e a busca iterativa por 3 caminhos disjuntos (S/Kademlia). O anúncio do alvo é verificável por si só, então um caminho que o encontre basta. `node tests/dht.mjs` usa esse código numa rede simulada: 100 mil nós (ou 1 milhão com `ZYPAY_DHT_SIZES=1000000`) com busca em até 3 rodadas no p99, 20% de saída sem aviso e um ataque Eclipse com 20% de nós maliciosos e 64 IDs colados na vítima, em que a vítima é encontrada em todas as buscas com caminhos disjuntos e em cerca de 25% com um caminho só. A tabela não guarda canais: no navegador só é possível consultar quem já tem canal aberto.

As consultas viajam pelos bootstraps, cada um responsável por uma faixa de IDs. Os 3 bootstraps responsáveis por um ID são escolhidos por hashing de rendezvous: cada par (ID, endereço) recebe uma nota pseudoaleatória e ganham as 3 maiores, entre os bootstraps do usuário e os divulgados já verificados. A cada 10 minutos, o nó publica nos responsáveis pela sua faixa em qual bootstrap está (`publish`). O índice só guarda esse endereço, por 15 minutos e no máximo 2.048 entradas por segmento, com a cota de IP das presenças novas. Para achar uma contraparte por ID, o cliente pergunta ao próprio bootstrap e aos 3 responsáveis em paralelo. Só vale o anúncio assinado pelo próprio nó e servido pelo bootstrap que ele declara. Um responsável que minta ou omita é coberto pelos outros dois, e um endereço desconhecido indicado pelo índice só é consultado depois de verificado. `node tests/index.mjs` usa 4 bootstraps PHP reais.

## Malha entre bootstraps (fase 3 do plano de escala)

A cada 10 minutos, o cliente conta ao seu bootstrap até 4 outros bootstraps que ele já verificou e recebe a lista dos que foram relatados por clientes de pelo menos 3 faixas de rede diferentes nas últimas 24 horas (`ZYPAY_BOOT_QUORUM`). Cada endereço recebido ainda passa pelo desafio de versão e comissão antes do uso. Assim, cada bootstrap conhece os demais sem guardar banco de dados nem fazer requisições a outros servidores.

Sem uma escolha explícita do usuário, o nó mora no bootstrap mais próximo do seu ID pelo mesmo hashing de rendezvous, entre os confiáveis já verificados neste aparelho e os divulgados que respondem ao desafio há pelo menos 24 horas sem falhas. Com um só candidato, nada muda. A escolha do usuário nunca é trocada, e o Asaas continua restrito aos bootstraps confiáveis. Se a casa falhar, o cliente volta aos outros como antes. `node tests/balance.mjs` mede 100 mil nós em 200 bootstraps: o mais carregado fica em 1,13 vez a média, e a queda de um bootstrap espalha os nós dele por todos os outros.

## Testes reproduzíveis

Na raiz do projeto, com Node.js 24, PHP no PATH e Chrome instalado, execute

```powershell
php -l p2p/bootstrap.php
php -l p2p/api.php
php -l api/index.php
php -l p2p/files.php
node tests/protocol.mjs
node tests/defenses.mjs
node tests/attacks.mjs
node tests/stability.mjs
node tests/quiet.mjs
node tests/dht.mjs
node tests/index.mjs
node tests/mesh.mjs
node tests/balance.mjs
node tests/gossip.mjs
node tests/browser.mjs
node tests/preferred.mjs
node tests/messages.mjs
node tests/resilience.mjs --stun
node tests/scale.mjs --apache --chrome --sustain
node tests/scale.mjs --apache --window
node tests/capacity.mjs
node tests/ice.mjs --lost-candidate
```

Para outro executável do Chrome, defina `ZYPAY_BROWSER`. Os testes iniciam servidores PHP em portas locais temporárias. O teste de navegador usa perfis isolados e verifica os indicadores, canais reais, histórico propagado, troca de servidor, recarga, troca de aba responsável, reposição de vizinhos e envio sem bootstrap. A simulação de topologia até 512 participantes verifica as regras de seleção, sem simular a carga de 512 navegadores.

`node tests/ice.mjs` testa candidatos tardios e recuperação de resposta perdida. `node tests/assisted.mjs` bloqueia a abertura direta, verifica a sessão alternativa e o retorno ao WebRTC. `node tests/payments.mjs --assisted` simula liquidação sem WebRTC.

O teste de mensagens examina as três rotas, bloqueia o WebRTC nos perfis de teste e simula a perda seletiva de mensagens e recibos. Usa servidores PHP reais em loopback. Não reproduz os diferentes equipamentos NAT e firewalls de redes externas.

O teste de resiliência simula uma queda e limita a banda e a latência pelo Chrome. A opção `--stun` acrescenta uma consulta ao STUN externo. Um candidato `srflx` confirma a resposta do serviço, sem comprovar conectividade entre operadoras.

O teste de escala usa 640 identidades assinadas com 12 requisições simultâneas e aumenta as duas cotas de origem apenas no servidor de teste para simular todos os perfis no mesmo IP. `--apache` abre uma instância isolada do XAMPP do Windows em loopback. Omita essa opção para usar o servidor interno do PHP. `--sustain` acrescenta cinco ciclos de renovação. `--chrome` adiciona o participante 641 em um navegador, com WebRTC desligado para medir a descoberta. O teste verifica registro, renovação, paginação e uma entrega cifrada. Não mede 641 navegadores com tráfego simultâneo de canais WebRTC.

## Pagamentos

O protocolo [Zypay de pagamentos](PAGAMENTOS.md) usa a identificação e os canais da malha. A negociação usa WebRTC direto ou uma sessão assistida autenticada entre os dois nós. O convite de conexão pode usar as rotas de mensagens cifradas. A ação asaas-pix atende a instituição de pagamento pela rota autorizada, separada da descoberta P2P.
