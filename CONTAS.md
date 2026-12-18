# Contas locais do Zypay2

Abra [o aplicativo local](http://localhost/Zypay2/) ou use HTTPS. O navegador precisa oferecer IndexedDB, Web Crypto, Web Locks, Web Workers e WebAssembly. Cada perfil de navegador mantém suas próprias contas. O cadastro exige um novo login antes de abrir as telas internas.

O **ID do usuário** mostrado em Conta é o ID completo da rede P2P. A instalação compartilha esse nó entre as contas locais. O identificador numérico interno continua vinculando a carteira e o diário a cada conta.

## Armazenamento e senha

- O banco `Zypay2-Accounts:` usa o caminho da instalação em minúsculas como sufixo. O IndexedDB separa as origens por protocolo, domínio e porta. A tabela `accounts` guarda ID local de 12 dígitos, nome, revisão, versão do algoritmo, salt e hash. O índice único impede cadastros simultâneos do mesmo nome.
- O nome de cadastro aceita de 1 a 32 letras minúsculas de a a z. No login, espaços nas extremidades e diferenças entre maiúsculas e minúsculas são ignorados apenas no nome.
- As senhas aceitam de 8 a 128 caracteres Unicode após normalização NFC, incluindo espaços. O aplicativo recusa repetições, sequências evidentes e uma lista local curta de senhas comuns.
- O cálculo usa Argon2id v19 com 64 MiB de memória, três passagens, paralelismo 1, salt aleatório de 16 bytes e saída de 32 bytes. A troca de senha gera outro salt. A escolha segue a [orientação da OWASP para armazenamento de senhas](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). A distribuição local de `hash-wasm` 4.13.0 e sua licença ficam em `auth/vendor`.
- O navegador verifica a senha em um worker. A aba que já carregou o worker e verificou os arquivos assinados pode conferir as senhas se o servidor ficar inacessível antes de começar uma nova verificação. A primeira abertura exige acesso aos arquivos do site. Se a leitura de um arquivo for interrompida durante a conferência, a operação aguarda uma nova verificação completa. Uma assinatura inválida ou um arquivo divergente bloqueia a aba. Verifique a distribuição antes de recarregar.

## Senha de transações

Configure em **Configurações → Carteira → Senha de transações**. O aplicativo usa Argon2id com salt próprio e limitação de tentativas. É necessário informar a senha anterior para alterá-la. Não há redefinição por SMS. A senha é exigida para os valores altos descritos em [Pagamentos](PAGAMENTOS.md). Uma vez configurada, também será pedida para autorizar um bootstrap do Asaas e revelar a chave privada. Antes de revelar a chave, confira os últimos seis caracteres do endereço público. Ao copiar, confira todo o destino no aplicativo receptor.

## Carteira USDC na Celo

O cadastro gera uma conta EVM local, destinada ao [USDC nativo da Circle](https://developers.circle.com/stablecoins/usdc-contract-addresses) na [Celo Mainnet, rede 42220](https://thegraph.com/docs/en/supported-networks/celo/). A geração dispensa RPC, depósito ou transação. O endereço da carteira é individual e difere do contrato do token. O saldo de USDC é consultado no RPC da Celo. O extrato mostra operações registradas pelo aplicativo neste perfil. O envio assinado usa a rede principal. Consulte [Pagamentos](PAGAMENTOS.md) antes de operar.

- Cada chave privada secp256k1 é gerada com aleatoriedade criptográfica do navegador, independentemente da senha. O endereço deriva dos 20 bytes finais do Keccak-256 da chave pública sem o prefixo de formato e recebe a soma de verificação [EIP-55](https://eips.ethereum.org/EIPS/eip-55).
- O banco na versão 2 grava a conta e o objeto `wallet` na mesma transação. O endereço `wallet.address` fica legível. O campo `wallet.ciphertext` contém os 32 bytes cifrados da chave privada e os 16 bytes de autenticação. A carteira também guarda versão, rede, salt de 16 bytes e IV de 12 bytes.
- Na versão 1 do formato da carteira, a chave AES-256 é derivada com os mesmos parâmetros Argon2id do login, usando o prefixo UTF-8 `Zypay2/wallet/v1/` seguido do salt próprio da carteira. O hash de login fica separado. O [AES-GCM](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) autentica como dados adicionais a sequência UTF-8 `Zypay2/wallet/1/42220/{id}/{address}`. O login valida a integridade e a correspondência entre chave e endereço antes de liberar a conta.
- O perfil da sessão contém o endereço público. A troca de senha cifra a mesma chave novamente com novo salt e IV e confirma a gravação junto com o novo verificador. O ID permanece estável mesmo quando o usuário muda de nome. Contas da versão anterior podem criar uma carteira em **Configurações → Carteira** mediante confirmação da senha.
- A chave privada só é exibida após nova verificação da senha. A tela a oculta após 30 segundos, ao ocultar a aba, sair do painel ou encerrar a sessão. Copiar exige confirmação. A ocultação não limpa a área de transferência do sistema.

**Antes de receber fundos, faça uma cópia segura da chave privada fora do navegador.** A perda da chave e da conta local pode impedir definitivamente o acesso aos ativos. Nunca forneça a chave a outras pessoas. Prefira uma senha longa e única, pois uma cópia dos dados locais permite testar senhas offline.

As dependências [@noble/secp256k1](https://github.com/paulmillr/noble-secp256k1) 3.3.0 e [@noble/hashes](https://github.com/paulmillr/noble-hashes) 2.5.0 ficam em `auth/vendor` com suas respectivas licenças. O aplicativo carrega o código localmente.

## Acesso

- Cinco erros seguidos para um nome bloqueiam as tentativas por 30 segundos. A cada nova falha após esse período, a espera dobra até 15 minutos. A cada 20 erros consecutivos no conjunto das contas, há uma pausa geral de um minuto. A tabela `limits` mantém os contadores entre abas e recargas. Contadores inativos por mais de 30 minutos são desconsiderados.
- Cada aba exige login. A sessão existe em memória e termina ao sair, recarregar, deixar a página, atingir 10 minutos de inatividade ou completar 8 horas. Na expiração automática com oferta publicada ou negociação aberta, a carteira fica destravada só em memória para o motor seguir em segundo plano (ver PAGAMENTOS.md). Alterar nome ou senha exige a senha atual. A alteração e a saída explícita encerram outras sessões da mesma conta pelo BroadcastChannel.
- A rede P2P continua ativa em segundo plano. O nó e as configurações de rede pertencem ao perfil do navegador e são compartilhados pelas contas da instalação. A autenticação não envia nomes, senhas ou hashes ao bootstrap ou aos pares.

## Backup e restauração

Em **Configurações → Backup**, confirme a senha de acesso e, se cadastrada, a senha de transações. Defina uma senha forte para o arquivo, repita e escolha **Salvar backup**. O arquivo .zypay é cifrado por AES-256-GCM com chave derivada por Argon2id, salt aleatório de 16 bytes e IV de 12 bytes. O conteúdo inclui a conta atual, verificadores das senhas, carteira já cifrada, integrações, credencial da API, preferências, endereços, diretório de nós, registros, comprovantes e diário com reservas da API. Os segredos de outras contas, sessões abertas, códigos SMS e autorizações temporárias não são exportados. Mensagens em trânsito não são reenviadas.

Na tela de login ou em **Configurações → Backup**, abra **Importar backup**. Use apenas um arquivo seu, informe a senha do arquivo e a senha de acesso vigente quando ele foi criado. O limite é de 64 MiB. O cliente valida a carteira antes de incluir a conta. Uma coincidência de nome ou ID impede a substituição da conta local. Feche as outras abas e prefira restaurar no login de um perfil vazio. Arquivos antigos de configurações continuam restaurando apenas o tema em Configurações.

- Em um perfil vazio, a identidade P2P criada com suporte a migração também é restaurada. Desligue a instalação de origem antes de ligar a nova. Duas instâncias com o mesmo ID podem disputar a sessão da rede. As identidades antigas têm chaves não exportáveis. Nesse caso, ou se já houver outra conta no destino, o perfil conserva o próprio nó. A carteira USDC mantém o endereço original.
- A restauração preserva o histórico, encerra ofertas e arquiva pendências. Concilie as ordens com o banco, a rede e a instalação antiga antes de repetir uma operação. Confirme a confiança nas rotas do Asaas em P2P e reative a API depois de conferir seu endereço. A chave de instalação que identifica o dispositivo permanece local.
- O arquivo permite recuperar credenciais sensíveis. Use uma senha exclusiva e guarde o arquivo em local seguro. Uma cópia antiga continua válida e pode conter chaves ainda ativas. Revogue-as no serviço correspondente em caso de exposição.

## Recuperação e segundo fator

Conecte o TextBee em **Configurações → Integrações → Recuperação de senha**. Em **Conta → Segurança por SMS**, informe um celular com DDD ou em formato internacional, escolha se o segundo fator será obrigatório e confirme as senhas e o SMS. Para trocar de número, desative o vínculo atual com o código enviado ao número confirmado e cadastre o novo. Mantenha o dispositivo do TextBee e o celular de destino disponíveis. Se perder o acesso a ambos, o segundo fator pode impedir a entrada.

O link **Esqueci minha senha** inicia a redefinição local com um token de oito dígitos, válido por cinco minutos e cinco tentativas. Cada etapa aceita apenas o próprio token e existe um limite de cinco envios por conta e finalidade em 15 minutos, com pelo menos um minuto entre envios. A senha de transações permanece igual. A carteira é cifrada novamente com a nova senha e conserva o endereço. O login com segundo fator pede um novo token mesmo após redefinir a senha.

A recuperação exige uma segunda cópia cifrada da chave, protegida por uma chave AES-GCM não exportável do perfil. A verificação do SMS ocorre no próprio aplicativo. Código malicioso na origem ou acesso privilegiado ao navegador pode usar essa chave local. O SMS não protege contra o controle do navegador, do aparelho emissor, da conta TextBee ou da linha telefônica. A opção só é ativada após confirmar o celular.

## Limites

**Limpar os dados do site apaga as contas.** A recuperação por SMS também depende de dados locais. Não há recuperação por e-mail ou sincronização entre dispositivos.

A autenticação local controla a interface. Alguém com controle do perfil ou de um script na mesma origem pode modificar o armazenamento e o código. Uma cópia dos hashes permite testar senhas fora do aplicativo, sem os limites da interface. Use uma origem HTTPS exclusiva e autorização independente para operações financeiras. Consulte os [limites do armazenamento local descritos pela OWASP](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html#client-side-databases).

## Verificação

Os comandos `node tests/account-features.mjs` e `node tests/account-features.mjs --legacy` verificam importação entre perfis, integridade, recuperação, segundo fator e migração de identidades. Os envios por SMS são simulados.

Execute `node tests/page.mjs` para conferir interrupção da rede, alteração de arquivos, bloqueio de incorporação em frames e separação das identidades do painel público e da carteira.

O comando `node tests/wallet.mjs` testa a carteira no Chrome com perfis isolados. A verificação independente usa o módulo `node:crypto` com Argon2id, AES-GCM, secp256k1 e Keccak-256. Use uma instalação com esses algoritmos disponíveis, como o Node.js 24.22.3 usado nos testes. A suíte cobre cadastro interrompido, corrupção, rotação da senha, exibição temporária e migração de conta antiga.

Execute `node tests/auth.mjs` na raiz do projeto com PHP no PATH, Chrome e Node.js 24.7 ou mais recente com `crypto.argon2Sync`. Defina `ZYPAY_BROWSER` para outro executável compatível com Chromium. Os testes usam perfis temporários, conferem o hash com uma segunda implementação e simulam o avanço do relógio para verificar os tempos de bloqueio. As suítes `browser.mjs`, `preferred.mjs`, `messages.mjs` e `scale.mjs --apache --chrome` em `tests` exercitam o painel P2P com login real.
