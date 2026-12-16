# Integrações do Zypay2

Abra **Configurações → Integrações**. Selecione o cartão e o serviço. As opções de pagamento são Woovi e Asaas. O TextBee fica em Recuperação de senha.

| Serviço | Credenciais | Consulta de conexão |
| --- | --- | --- |
| Woovi | AppID da aplicação | [Empresa associada ao AppID](https://developers.woovi.com/api-redoc), por `GET /api/v1/company` com o cabeçalho `Authorization` |
| Asaas | Chave de API com permissão `ACCOUNT_INFO:READ` | [Situação cadastral da conta](https://docs.asaas.com/reference/consultar-situacao-cadastral-da-conta), por `GET /v3/myAccount/status/` com `access_token` |
| TextBee | Chave de API e ID do dispositivo Android | [Lista de dispositivos](https://textbee.dev/docs/devices), por `GET /api/v1/gateway/devices` com `x-api-key`. O ID precisa estar na conta e habilitado |

## Uso

1. Em **Configurações → P2P**, escolha pelo menos um endereço e marque **Confio neste bootstrap**. Você pode usar apenas o seu próprio servidor. Se houver mais de um autorizado, selecione o destino ao salvar a chave do Asaas. A confiança é por conta e URL exata. Para mudar a rota, cancele a conexão, escolha o novo servidor autorizado e digite a chave novamente. Cancele a conexão anterior antes de mudar de instituição. Use credenciais de produção.
2. Clique em **Salvar credenciais**. Os campos salvos ficam mascarados. O salvamento é local e não faz uma chamada à API.
3. Clique em **Testar conexão com a API**. Se a consulta falhar, corrija os campos necessários e salve novamente. Campos de credencial em branco mantêm os dados já salvos.
4. Clique em **Conectar**. Uma nova consulta confirma as credenciais antes de ativar o serviço. Só uma instituição de pagamento por conta pode ficar ativa, inclusive entre abas. O TextBee funciona independentemente da instituição escolhida.
5. **Cancelar conexão** desativa a integração local e mantém os dados salvos. A revogação da chave no provedor é uma operação separada.

A conexão confirma o acesso à consulta indicada. Uma resposta positiva do Asaas não garante aprovação cadastral. Um dispositivo TextBee habilitado pode estar sem rede. Essas consultas não criam pagamentos, enviam SMS ou redefinem senhas. Depois de conectar o TextBee, confirme o número de destino em **Conta → Segurança por SMS** para habilitar [recuperação e segundo fator](CONTAS.md). O envio usa a [API do TextBee](https://textbee.dev/docs/api-reference) e o dispositivo selecionado. Podem incidir custos da operadora.

As permissões de consulta da conta só validam a conexão. Para mediar PIX, a integração precisa também de acesso a saldo, cobrança, decodificação, pagamento e consulta de transações. Veja [Pagamentos](PAGAMENTOS.md).

## Execução e segurança

- Confirme novamente a confiança nas versões anteriores que só armazenavam a marcação. Para autorizar cada endereço, o Zypay autentica a conta e assina o vínculo com a carteira local. Mudar a preferência de conexão P2P não transfere essa autorização. Cada pedido confere o endereço e a assinatura. É possível revogar a confiança sem fornecer a senha.
- A Woovi recebe a criação com `autoApprove: false`. Antes de aprovar, o cliente consulta o rascunho pelo mesmo identificador, confere status, valor, tipo e QR ou destinatário e decodifica o PIX de novo. Uma resposta incompleta ou ambígua suspende a ação automática. Confira a [documentação da Woovi](https://developers.woovi.com/api-redoc) e o extrato antes de intervir.
- Em **Integrações → Segurança** do Asaas, mantenha a aprovação manual para saques, inclusive de IP autorizado. Se o servidor escolhido tiver IP de saída fixo, cadastre-o na [lista de IPs permitidos](https://docs.asaas.com/docs/whitelist-de-ips). Essa configuração é do titular da conta. Um PIX aguardando aprovação pode exigir ação no Asaas. O operador do bootstrap recebe a chave. O armazenamento local no navegador continua incompatível com a [recomendação oficial de guarda de chaves](https://docs.asaas.com/docs/chaves-de-api).
- O PHP aceita opcionalmente `ZYPAY_ASAAS_NODES` com IDs P2P separados por vírgula e `ZYPAY_ASAAS_MAX_CENTS` para limitar cada desembolso em centavos. O valor zero desativa desembolsos nessa réplica. O bootstrap registra apenas um resumo da combinação de ID do nó e ordem e a data para rejeitar um segundo pedido de pagamento por sete dias no armazenamento temporário local. Esse mecanismo não sincroniza réplicas e pode ser perdido se o diretório temporário for apagado. O cliente também bloqueia repetições em caso de resposta ambígua.

- A Woovi e o TextBee recebem consultas diretamente do navegador via HTTPS. O Asaas bloqueia a chamada entre origens do navegador. O nó assina a consulta e a envia diretamente ao bootstrap autorizado vinculado às credenciais. Durante uma indisponibilidade, as negociações via Asaas ficam suspensas. A chave só volta a ser usada na mesma rota. Nenhuma reserva P2P recebe a credencial por substituição automática. O operador do servidor autorizado pode ler a chave. A ação asaas-status de p2p/bootstrap.php exige PHP com cURL e certificados de confiança e retorna apenas o resultado da verificação. Use HTTPS fora do localhost e não configure registros de corpo de requisição nessa rota.
- As integrações são cifradas com AES-256-GCM no IndexedDB, com IV aleatório por gravação e chave Web Crypto não exportável por conta. A chave fica no mesmo perfil para permitir o uso em segundo plano. O backup completo inclui as credenciais dentro do arquivo cifrado. As chaves locais de proteção são recriadas na importação.
- A aplicação verifica as conexões ativas em intervalos de 15 minutos e quando a rede retorna. A verificação continua após o bloqueio automático. A saída explícita, a troca de conta e o encerramento da página interrompem a tarefa. O login seguinte retoma a verificação das integrações conectadas. O navegador pode suspender abas em segundo plano.
- Uma chave não exportável ainda pode ser usada por scripts da mesma origem com acesso ao IndexedDB. Use uma origem HTTPS dedicada, proteja o perfil do navegador e limite as permissões das chaves às operações necessárias. Limpar os dados do site remove as integrações e a carteira local.

## Testes

Execute `node tests/integrations.mjs` com os mesmos pré-requisitos de [CONTAS.md](CONTAS.md). O teste usa Chrome, IndexedDB e perfis temporários. As respostas externas são simuladas, incluindo rejeição de credenciais, falhas de rede, dispositivo desativado, concorrência e reconexão. Nenhuma chave real é necessária.
