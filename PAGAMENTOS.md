# Pagamentos Zypay2

**Este código pode transmitir valores reais na rede principal e solicitar pagamentos nas APIs de produção.** Os testes financeiros automatizados usam respostas simuladas. A liquidação real, as permissões de cada conta e as políticas de aprovação da instituição ainda precisam de validação controlada antes de oferecer o serviço ao público.

## Cotação em reais

A carteira opera em USDC. Na tela inicial, o saldo em reais é uma estimativa e o valor menor mostra as unidades em USDC. O preço de referência é a mediana dos preços dos participantes com ofertas ativas, incluindo as próprias. Cada participante contribui com um preço, calculado a partir das ofertas de compra e venda mais recentes. Ofertas vencidas, encerradas e de nós bloqueados ficam fora do cálculo. Poucos participantes podem influenciar essa referência. A taxa exibida não garante liquidez.

Sem ofertas utilizáveis, o cliente consulta [Coinbase](https://docs.cdp.coinbase.com/coinbase-business/track-apis/exchange-rates) e [Mercado Bitcoin](https://api.mercadobitcoin.net/api/v4/tickers?symbols=USDC-BRL). Usa uma resposta válida ou a média de duas cotações com diferença de até 5%. Resultados externos duram no máximo um minuto e cedem lugar a uma oferta assim que ela aparece. Se ambas falharem ou divergirem, o aplicativo mantém o saldo em USDC e bloqueia novas conversões sem preço.

A cobrança Zypay registra valor em centavos, cotação e bruto em milionésimos de USDC. O pagador confere a equivalência e recusa uma diferença superior a 5% da referência local, com tolerância mínima de um centavo. O comprovante preserva o preço da negociação. Em PIX, vale o preço da oferta aceita. Veja também a [API do Zypay](API.md).

## Como usar

- **Zypay** — Em Transferências → Receber → Zypay, informe o valor bruto em reais. O QR e o texto representam a mesma cobrança com ID único, nó, endereço, valor e validade de 15 minutos. O pagador usa Transferências → Pagar → Zypay, confere destino, saldo, líquido, comissão e teto de gás e autoriza com a senha. Antes de assinar, o aplicativo pede confirmação à outra ponta pelo canal direto.
- **NFC** — O recebedor pode gravar a cobrança em uma etiqueta NDEF vazia com espaço suficiente. O pagador lê essa etiqueta. O [Web NFC](https://developer.chrome.com/docs/capabilities/nfc) não oferece comunicação direta entre telefones. O QR e o código manual também funcionam sem NFC. Use HTTPS ou localhost e permita câmera ou NFC quando for solicitado.
- **Mercado** — Quem integra Woovi ou Asaas pode publicar uma oferta de compra e uma de venda, cada uma válida por até 15 minutos e para uma negociação integral ou parcial. A primeira reserva consome o anúncio. Uma sobra pode ser ofertada novamente. O anúncio é renovado enquanto o aplicativo está ativo. A falta de renovação o retira dos demais clientes em até 46 segundos, sujeito a diferenças nos relógios.
- **Receber PIX** — Em Transferências, informe o valor em reais. Um mediador com oferta de venda de USDC gera um único PIX Copia e Cola com o valor total, porque os aplicativos de banco não fazem etapas de teste. Antes de mostrar o código, o aplicativo confere de novo o saldo USDC do mediador na Celo. Não há envio de teste quando o mediador está na versão atual (acordo com `probe:0`); com mediador da versão anterior, o envio de 0,000001 USDC antes do restante continua. O valor mínimo é R$ 0,02. Confira quem receberá o PIX no aplicativo bancário. Após o crédito confirmado pela instituição, o aplicativo do mediador envia o USDC sozinho com a carteira destravada no login. Quem recebe vê a janela de processamento até a conclusão, ou a mensagem de erro com os logs. A cobrança não expira: o aplicativo cobra o mediador em 30 s, 1, 2, 4, 8 e 16 min e depois a cada 30 min até o USDC chegar, e a denúncia automática de 6 h continua valendo. Um PIX pago depois do prazo do QR ainda é conferido a cada 5 min por 24 h. Mediadores em versões antigas ainda geram a etapa de R$ 0,01, e o aplicativo aceita os dois formatos.
- **Pagar PIX** — Leia ou cole o BR Code. O aplicativo valida os campos e o CRC antes de compartilhar o código com o mediador. Para códigos sem valor embutido, o valor informado precisa ser confirmado pela consulta à instituição. Códigos de valor livre sem confirmação de valor ficam indisponíveis. O pagador autoriza a saída de USDC. Após conferir os créditos na Celo, o mediador autoriza o PIX integral em Transferências → Em andamento. A conclusão depende de consultar o pagamento na instituição. O destinatário deve conferir o crédito no próprio banco.
- **Escolha da oferta** — Os clientes de PIX podem usar Transferências sem vínculo bancário. A instituição é exigida do mediador. O aplicativo ordena as ofertas vigentes conhecidas por preço crescente em reais por USDC nos dois sentidos. Tenta a primeira com quantidade integral suficiente, sem combinar ofertas. Para pagar PIX, um preço menor em reais por USDC pode custar mais USDC ao pagador. Confira o total antes de autorizar.
- **Limite de liquidez** — Nenhum PIX mediado passa da liquidez do Mercado. Ao digitar o valor em Pagar PIX ou Receber PIX, o aplicativo consulta as ofertas vigentes e calcula o maior valor que uma única oferta atende, já com o limite por negociação do mediador e sem nós bloqueados. Ofertas não são somadas. Acima disso, o aviso aparece na mesma tela com o máximo disponível e o botão de continuar fica travado. O motor repete a conferência ao criar a ordem.
- **Publicar oferta** — As duas ofertas conferem a instituição (compra: saldo para pagar os PIX; venda: a instituição responde para gerar as cobranças) e o saldo USDC livre. O USDC necessário fica congelado enquanto a oferta estiver aberta: na venda, o valor, a comissão, a caução de 20% e 0,05 USDC de gás; na compra, a caução de 20% e o gás. O saldo congelado não sai em transferências Zypay, pagamentos PIX ou outras ofertas, e cada mediação usa só a sua parte. Se o saldo na Celo cair abaixo do congelado (USDC movido fora do app), a oferta é retirada do Mercado sozinha.
- **Dados do PIX e extrato** — A tela da negociação e o extrato mostram o recebedor do PIX e o banco de destino (informados pela instituição do mediador; sem essa informação, o nome gravado no código), o valor em reais, as carteiras de origem e destino, o valor em USDC, o saldo USDC antes e depois, as taxas, o preço por USDC, data e hora, a identificação e o contrato escrow. O extrato é uma tela só, com **Compartilhar comprovante (PDF)**: o PDF é gerado no aparelho; no Android abre o Compartilhar do sistema.
- **Listas paginadas** — As ofertas do Mercado aparecem 10 por página, em preço crescente, com as próprias no topo. O extrato também mostra 10 movimentações por página, respeitando os filtros.
- **Transferir em um clique** — Em Zypay e PIX (pagador, mediador que envia USDC e mediador que paga o PIX), a ordem mostra só Transferir e Consultar andamento. Um clique confere saldo, taxas e testemunhas, assina com a carteira destravada no login e acompanha até a conclusão numa janela de processamento. As regras do PIX seguem no motor: teste mínimo, restante, saldo conferido antes de cada etapa e denúncia automática. A senha de transações é pedida na janela nas contas antigas que a têm; nas outras, a senha da conta é pedida acima de R$ 50 ou do total diário sem senha. A prova da comissão é sempre compartilhada para os limites do Mercado. Ordens da API e sessões sem carteira destravada mantêm a autorização com senha.
- **Mediação automática** — Publicar uma oferta é o consentimento para mediar. No Receber PIX, o mediador envia o USDC assim que a instituição confirma o PIX. No Pagar PIX, o mediador autoriza o PIX sozinho depois de receber o USDC, e o envio continua esperando a finalização na Celo. Quem tem senha de transações a informa uma vez ao publicar a oferta; ela fica só na memória da aba por até 2 h 15 min e some ao recarregar ou sair. Falhas tentam de novo com intervalo crescente, e o Transferir continua disponível como alternativa manual.

Mantenha a aba e os dois dispositivos online. Quando a sessão expira sozinha (10 minutos parado ou 8 horas) e ainda há oferta publicada ou negociação aberta, a tela volta ao login, mas a carteira continua destravada em memória e o motor segue em segundo plano: as ofertas continuam divulgadas e validadas (saldo congelado, PIX conectado), o mediador aceita negociações novas dessas ofertas e as ordens em andamento terminam. Quando não sobra oferta nem negociação aberta, a carteira sai da memória. Sem oferta nem negociação, a expiração encerra tudo como antes. A tela de login permanece protegida: publicar ofertas, iniciar operações, autorizar pela API e ver dados exigem entrar de novo. Sair da conta, trocar de conta, recarregar ou fechar a página encerra o motor. A página não pode impedir o navegador ou o sistema operacional de suspender a execução.

### Autorização e recuperação

Acima de R$ 50 em PIX ou Zypay, a transferência é confirmada com a senha da conta. O Zypay não cria mais senha de transações (pedido do Luan, 18/12): contas antigas que já têm uma continuam usando-a em **Configurações → Carteira**, onde podem trocá-la ou removê-la. Quem publica oferta confirma a senha (de transações ou da conta) uma vez, e ela fica só na memória da aba para a mediação automática.

O aplicativo cria um Web Worker para assinar uma única ordem validada. O worker mantém a chave privada cifrada em memória com uma chave AES-GCM efêmera não exportável. A autorização dura até 15 minutos e termina ao concluir as assinaturas, sair da conta ou recarregar. A senha não é gravada. A cada etapa o aplicativo verifica a ordem, o destino, os valores, a comissão, o diário e a sequência da carteira. O aplicativo não aumenta o teto autorizado automaticamente. Operações que dependem de novas assinaturas após recarga exigem autenticação em **Transferências → Em andamento**. Não repita a cobrança.

Para o pagamento PIX, o mediador pode autorizar a ordem já recebida enquanto aguarda a finalização. A permissão é específica para os hashes conferidos e expira após duas horas. Pode ser cancelada enquanto estiver pendente. As integrações ficam disponíveis após o bloqueio de tela. Uma autorização nova não é concedida durante o bloqueio.

### Limites por negociação PIX

O limite efetivo é o menor dos limites de histórico e testemunhas. O aplicativo aplica o limite ao criar a oferta e confere a operação nas duas pontas. Os valores abaixo são parâmetros iniciais para o piloto. Os dias contam a partir da primeira auditoria observada localmente. Uma denúncia ou alerta reduz a classificação em um nível, independentemente das condições de bloqueio.

| Histórico auditado | Contrapartes | Dias | Volume mínimo em USDC | Votos favoráveis | Limite |
| --- | --- | --- | --- | --- | --- |
| 0 | 0 | 0 | 0 | 1 | R$ 50 |
| 10 | 3 | 1 | 10 | 2 | R$ 250 |
| 50 | 10 | 7 | 100 | 3 | R$ 1.000 |
| 100 | 20 | 15 | 500 | 4 | R$ 5.000 |
| 500 | 50 | 30 | 2.500 | 5 | R$ 10.000 |

Na confirmação do envio de USDC, o pagador pode permitir a divulgação da prova da comissão. Essa opção começa desmarcada. Um hash público pode associar os nós à carteira e indicar a faixa de valor. Sem essa opção, o comprovante bilateral mantém o compromisso criptográfico com a taxa. A divulgação não é necessária para transferir, mas a promoção de limite exige taxas auditadas.

O nó auditor verifica a transação no USDC da Celo, o evento de transferência, a finalização e a referência vinculada à ordem e aos dois IDs. O volume comprovado para o limite usa o menor bruto compatível com a comissão arredondada. Cada transação entra uma vez. O diário mantém até 4.096 auditorias e a verificação ocorre gradualmente. A amostra de cada nó pode ser diferente. O pagamento da comissão não prova que o banco pagou o PIX. Os limites valem por operação e não constituem um teto diário global.

## Contabilidade e riscos

Cada prova de transferência exige que pelo menos dois provedores concordem com o mesmo par de transação e recibo. O cliente confere a rede, o bloco, a posição, o evento de transferência e a sequência dos envios antes de aceitar a liquidação. Antes de enviar o PIX ou aprová-lo na instituição, o aplicativo confere novamente a autorização, os termos da negociação e a integração vinculada. Se uma chamada bancária já tiver sido aceita, o bloqueio local não desfaz a operação.

**Quem paga as taxas no PIX (regra do Luan, 18/12/2026).** Nas negociações PIX com escrow, a comissão de 0,5% e o gás do mediador (0,02 USDC, fixo) são pagos por quem usa o Zypay. No Receber PIX, quem recebe pelo app ganha o valor do PIX convertido menos a comissão e o gás. No Pagar PIX, quem paga pelo app trava o valor do PIX convertido, mais o gás do mediador, mais a comissão (0,5% sobre os dois), além do próprio gás. O mediador do Mercado e quem paga ou recebe pelo app do banco não pagam taxa. O contrato v2 não mudou: ele exige comissão de pelo menos 0,5% para a carteira oficial, e os dois apps conferem no contrato o valor exato antes de qualquer envio (`pixTerms` em `payments/escrow.js`). O mediador recusa pedidos sem a marca da regra nova (`payer: 1`), então um app antigo ou adulterado não consegue empurrar as taxas para ele. As transferências Zypay seguem iguais. Por decisão do Luan (cartão de 18/12), o PIX pelo fluxo antigo, sem escrow, foi bloqueado: mediadores atualizados recusam esse pedido e o app só usa ofertas com escrow para PIX. Apps antigos precisam atualizar para pagar ou receber PIX.

O cliente usa centavos e milionésimos de USDC. O preço admite seis casas decimais. O resultado da divisão e a comissão de 0,5% são arredondados para cima na menor unidade de USDC. A comissão é enviada para `0x2994468a60f4843986bc0c7C604d2478aD7bDB46`.

| Operação | Débito e crédito |
| --- | --- |
| Zypay | O débito fica limitado ao bruto. O destino recebe o bruto menos a comissão e a reserva de gás. |
| Pagar PIX | O cliente autoriza até o bruto cotado em USDC. O mediador recebe o líquido e paga o PIX integral. |
| Receber PIX | O mediador recebe o PIX e envia o total cotado de USDC. Comissão e gás saem do saldo dele além desse valor. |

O cliente consulta `forno.celo.org`, `celo.drpc.org` e `celo-rpc.publicnode.com`. Exige pelo menos duas respostas da rede Celo e concordância de dois provedores em saldo, nonce e campos relevantes da transação e do recibo. Altura e estimativas usam a mediana dos três ou, com dois, a menor altura e o maior teto de gás. A publicação usa um provedor por tentativa. Após erro, o cliente consulta o hash antes de reapresentar os mesmos bytes por outro RPC. O cliente confere a rede 42220, usa o [USDC nativo](https://developers.circle.com/stablecoins/usdc-contract-addresses) e o [adaptador de taxas da Celo](https://docs.celo.org/developer/fee-currency). A assinatura [CIP-64](https://github.com/celo-org/txtypes) usa o tipo `0x7b`, os preços sugeridos pelo RPC e estimativas de gás para os dados de cada envio. O custo real pode variar. O gás não utilizado fica com o remetente. A estimativa não garante o menor preço possível. Tarifas da instituição podem reduzir o saldo do mediador.

Quando as duas pontas estão na versão atual, o pedido leva `direct:1` e o acordo é assinado com `probe:0`: são só dois envios, principal e comissão, sem teste (Zypay e PIX). Se a outra ponta é da versão anterior, ela ignora o campo, assina `probe:1` e o principal é dividido. Nesse caso, primeiro são enviados 0,000001 USDC, já incluídos no líquido. Só depois que os dois dispositivos conferem esse crédito na Celo é que o remetente transmite o restante e, após sua confirmação, a comissão. A cotação inclui gás dos três envios. Cada etapa é assinada separadamente. Antes de publicar a etapa, os bytes assinados e o hash são salvos no IndexedDB, cifrados por conta com AES-GCM e chave não exportável do perfil. O aplicativo só envia a comissão depois de verificar o principal. A conferência exige o hash, contrato, remetente, destinatário, valor, identificador da ordem no calldata, evento Transfer, sucesso e pelo menos cinco blocos posteriores. Antes do desembolso bancário, o aplicativo também exige que pelo menos dois RPCs da Celo atestem a altura `finalized` e o hash canônico de cada bloco. [O processo de finalização](https://docs.optimism.io/op-stack/transactions/transaction-finality) pode levar dezenas de minutos. Códigos de validade conhecida inferior a 30 minutos são recusados ao abrir uma ordem. Mesmo uma cobrança aceita pode expirar durante a espera. Uma transação revertida pode consumir gás.

A troca entre PIX e Celo não é atômica. O mediador pode ficar offline, não honrar a troca ou informar um comprovante falso. O outro cliente tem acesso ao relato assinado do mediador sobre o PIX. A comprovação bancária independente só está disponível a quem tem acesso à instituição. O teste não garante a entrega do PIX ou do saldo. Para um BR Code de terceiros, o teste ocorre em USDC. A instituição paga o código uma única vez no valor confirmado, pois uma tentativa parcial pode invalidar uma cobrança de uso único.

## PIX com escrow (rede principal)

O ZypayEscrow ([contracts/](contracts/README.md)) está publicado na Celo em `0x4a323aeb706846798f871f722af222a34775ac0a`. Mediadores com saldo para a caução de 20% (mais o gás) anunciam ofertas com `escrow:1`, e clientes atualizados negociam com eles pelo contrato, sem o envio de teste de 0,000001 USDC (`payments/escrow-desk.js`, gás em USDC por CIP-64 em `payments/escrow-chain.js`):

- Receber PIX: o mediador trava USDC, comissão e caução antes de gerar o QR. O cliente confere o contrato antes de mostrar o QR. O mediador libera quando a instituição confirma o PIX. Se o cliente marcar "PIX pago" e o mediador não liberar em 6 h, o cliente resgata o USDC e a caução. Quem não tem USDC recebe 0,02 USDC adiantados para o gás.
- Pagar PIX: o mediador trava a caução; o cliente confere e, em Transferir, trava o USDC. O mediador paga o PIX e marca pago. Códigos com pelo menos 10 min de validade são aceitos (maquininhas); se a instituição recusar o código (vencido, ou recusa por 5 min) antes de qualquer PIX sair, o mediador desiste sem multa e o USDC volta ao cliente. O cliente libera ou contesta; sem contestação em 6 h, o mediador recebe. Sem PIX pago em 30 min, o cliente recupera o USDC e leva a caução.
- A comissão de 0,5% vai à carteira oficial pelo próprio contrato. As negociações ficam no diário cifrado da conta (`state.escrows`), que entra no backup.

**Contrato v2** (`0x5e2275efb4fa258f5c38344f6bfa981f1300afae`, publicado em 18/12/2026). Negociações novas entre apps atualizados usam o ZypayEscrowV2:

- Receber PIX é automático: o mediador consulta a instituição pelo código Copia e Cola e libera quando o PIX cai. Não existe o botão "Já pagaram".
- Sem PIX em 30 min, o mediador abre a contestação sozinho e gera um código novo. Só aí o cliente recebe a notificação "Contestação aberta", com os dados da transação e o código para concluir. Quando o PIX cai, o USDC é liberado sozinho e a contestação é encerrada.
- Prazo da contestação: 72 h. Sem solução, tudo volta a quem travou: USDC e comissão a quem travou o USDC (mediador no Receber PIX, cliente no Pagar PIX) e a caução ao mediador.
- Se o mediador não responder perto do prazo do PIX, o app do cliente marca pago sozinho para proteger o USDC.

**Ordens em andamento** (18/12/2026):

- Ao abrir o app, voltar a ele ou voltar a internet, as negociações abertas são consultadas na hora, sem a espera acumulada das falhas anteriores. Depois de cada avanço, e nos primeiros 3 min de um PIX aguardando a instituição, a próxima consulta sai em segundos em vez de 10 s. As confirmações na Celo são consultadas a cada 1 s no começo. Cada lado avisa o outro quando libera o USDC.
- Conta com senha de transações (ou negociação acima de R$ 50 sem ela, com a senha da conta): a senha não fica gravada, então depois de reabrir o app as etapas assinadas (marcar pago, liberar, resgatar, cancelar) esperam a senha. A lista Em andamento e a tela da ordem mostram "Confirmar senha e continuar".
- Mediador do Pagar PIX que ficou com o app fechado durante todo o prazo, sem enviar o PIX: ao reabrir, devolve o USDC ao cliente (a caução vai ao cliente, como o contrato manda), sem esperar o cliente abrir o app.
- "Cancelar operação", sem mudar o contrato: o cliente do Pagar PIX cancela sozinho antes de travar o USDC; depois de travar, o mediador recebe o pedido (`esAbort`) e devolve tudo sem multa se ainda não enviou o PIX (se já enviou, recusa). O mediador do Pagar PIX cancela antes de pagar o PIX, sem multa. O cliente do Receber PIX devolve o USDC ao mediador, depois de confirmar com ele que o PIX não caiu. Mediadores de versões anteriores recusam o pedido e o prazo normal do contrato continua valendo. Ordens do fluxo anterior sem nenhum valor movimentado também podem ser canceladas.

Clientes e mediadores antigos, e as transferências Zypay diretas, seguem o fluxo abaixo, com o envio de teste, porque a versão base exige esse teste nos acordos.

## Teste de liquidez (fluxo anterior)

Não existe custódia: cada carteira mantém o próprio saldo até assinar cada etapa. A segurança vem de consultar a liquidez antes de cada envio e de arriscar apenas o valor mínimo da rede, 0,000001 USDC, até que todos confirmem que o restante existe.

| Momento | Quem confere | O que é conferido |
| --- | --- | --- |
| Abertura | Recebedor ou mediador | Saldo USDC da carteira de origem na Celo (bruto, ou bruto e comissão no recebimento PIX). No pagamento PIX, saldo da instituição do mediador. |
| Escolha da oferta de recebimento PIX | Cliente | Saldo USDC do mediador. Ofertas sem saldo são ignoradas. |
| Antes do PIX de teste | Cliente | Saldo USDC do mediador. Sem saldo, nenhum PIX é solicitado. |
| Antes da primeira assinatura | Recebedor ou mediador | Saldo da origem igual ou maior que o líquido mais a comissão. |
| Depois do teste, antes do restante | Remetente | O próprio saldo cobre o restante, a comissão e o teto de gás das duas etapas. |
| Depois do teste, antes do restante | Recebedor ou mediador | A origem ainda tem o restante e a comissão. No pagamento PIX, a instituição do mediador ainda cobre o valor. |
| Antes de liberar o restante do PIX | Mediador e cliente | O mediador ainda tem o USDC e a comissão. |
| Antes do PIX final | Mediador | Saldo da instituição, como antes. |

**Transferência direta.** Entre versões atuais, o pagador envia o valor e a comissão, e a ordem é confirmada pelas duas assinaturas. Com a versão anterior do outro lado, o pagador envia antes 0,000001 USDC e os dois dispositivos consultam novamente o saldo da origem.

**Transferir para um contato.** Em Pagar → Zypay → Transferir → Transferir para um contato, o pagador informa o ID do usuário de destino (ou escolhe um contato salvo) e o valor. O app pede ao destinatário (aberto, conectado e na versão atual) que gere a cobrança Zypay pela rede P2P e segue com o fluxo do código de transferência. O destinatário limita cobranças abertas a pedido de terceiros (3 por contato, 20 no total, 10 convites por minuto). O ID e o nome do contato ficam no diário cifrado da conta e no backup.

**Escolha do mediador.** Quem tem oferta de venda vende USDC e recebe PIX (Receber PIX); quem tem oferta de compra compra USDC e paga o PIX (Pagar PIX). O cliente começa pela oferta mais vantajosa para ele (menor preço de venda ou maior preço de compra) e ignora ofertas fora da faixa de 25% da cotação externa (Coinbase e Mercado Bitcoin). Com isso, circular o mesmo dinheiro entre duas contas sempre paga o spread e a comissão, sem lucro.

**Janela de etapas.** Ao iniciar uma operação (Zypay por aproximação, QR Code, código ou contato, e PIX), a janela mostra só a etapa atual, quantas faltam e a tentativa. O detalhe fica em Ver detalhes / Ver logs do erro, no fim.

**Pagamento PIX mediado.** O pagador envia 0,000001 USDC ao mediador. Após a confirmação, o sistema consulta novamente o saldo USDC do pagador e o saldo da instituição do mediador. Com liquidez, o pagador envia o restante ao mediador. Confirmada a entrega na Celo, o mediador paga o PIX ao destino final pela instituição.

**Recebimento PIX mediado.** O cliente paga R$ 0,01 ao mediador. O código do restante só aparece se o mediador ainda tiver o USDC e a comissão. Após o PIX integral, o mediador envia 0,000001 USDC ao cliente, que confere de novo o saldo do mediador antes do restante.

O saldo bancário de quem paga um PIX pelo próprio banco não é consultado, porque essa conta não está integrada ao aplicativo. O pagador só arrisca R$ 0,01 até o mediador confirmar a liquidez.

### Detecção automática de fraude

O aplicativo registra uma denúncia automática, sem descrição, carteira ou valor, nos casos abaixo. A denúncia usa o mesmo vínculo assinado e as mesmas regras de reputação e bloqueio descritas adiante.

- A carteira de origem reduz o saldo abaixo do restante prometido depois do teste confirmado. O recebedor encerra a ordem sem liberar o restante.
- O mediador retira o USDC depois do PIX de teste ou do PIX integral, antes de enviar o teste em USDC.
- O mediador não conclui a entrega em até 6 horas depois de receber o pagamento integral. A ordem continua aberta e pode ser concluída. A conclusão posterior restabelece a sequência local.

Uma denúncia automática conta como falha da negociação com aquele nó. Três falhas consecutivas bloqueiam o nó localmente. Na rede, a denúncia sem recibo bilateral entra como alerta e reduz um nível de limite. O bloqueio pela taxa de denúncias continua exigindo 3 denunciantes distintos. A falta de saldo da própria carteira não gera denúncia. O envio para e o restante não é assinado.

## Interrupções

- Consulte **Transferências → Em andamento** e o **Extrato** antes de tentar outra operação. Confira os hashes na rede e o identificador do PIX na instituição. O extrato é local e inclui operações do aplicativo.
- No pagamento PIX, se o mediador não confirmar o teste, é possível encerrar após a confirmação desse crédito na Celo, enquanto o restante não foi liberado. Ao vencer o prazo, o processamento tenta encerrar nessas mesmas condições. O teste e o gás são irreversíveis. O encerramento voluntário não conta como falha do nó. Se o PIX de R$ 0,01 for pago e a cobrança restante expirar, confira o extrato e concilie diretamente com o mediador.
- Em caso de resposta perdida na Celo, o cliente consulta o hash e pode reapresentar os mesmos bytes assinados. O código não altera preço ou nonce em uma operação já assinada. Uma transação que ficou abaixo do preço da rede, reverteu ou teve seu nonce substituído pode exigir intervenção manual. Não apague o armazenamento durante uma pendência.
- No PIX, o estado é gravado antes do pedido de pagamento. Uma resposta ambígua impede um segundo POST automático. A Woovi permite consultar pelo identificador de correlação. Se o Asaas não retornar o ID, confira o extrato e procure a instituição antes de prosseguir. Uma aprovação adicional exigida pelo banco deve ser feita nos canais autorizados por ele.
- A Woovi é acessada diretamente conforme sua [API](https://developers.woovi.com/en/api-redoc). A operação depende de permissões e CORS. As rotas do Asaas para [cobrança](https://docs.asaas.com/docs/creating-a-static-qr-code) e [pagamento](https://docs.asaas.com/reference/pay-a-qrcode) passam exclusivamente pelo bootstrap autorizado e vinculado à chave. Uma falha suspende o uso da integração até o retorno do servidor, mesmo que outro esteja disponível para a rede P2P. Marque a confiança no endereço exato em Configurações → P2P antes de usar o Asaas. O operador pode ler credenciais e dados do PIX. Nunca habilite registro dos corpos de requisição nessas rotas. O bootstrap exige cURL com TLS. O contrato com a instituição pode exigir permissões adicionais.
- Encerrar a sessão descarta as autorizações em memória. Transações já assinadas continuam válidas. O aplicativo pode reconciliar os hashes ao entrar novamente. A perda dos dados do navegador apaga inclusive o histórico de ordens, assinaturas e bloqueios. A chave privada recupera o controle da carteira, sem recuperar as ordens.

## Confiança e distribuição

O convite cifrado pode usar as rotas da malha. A negociação, o código PIX e as confirmações usam preferencialmente WebRTC direto. Se a rota direta falhar, dois nós no mesmo bootstrap ou em servidores interligados podem negociar em sessão cifrada de ponta a ponta com desafios assinados e chaves efêmeras por direção. A fila do PHP não é comprovante de entrega ou de pagamento. Mensagens comuns da malha só podem convidar para conectar. O limite de cinco vizinhos inclui a conexão da negociação. Os canais sincronizam diretórios de nós e bootstraps.

O diário local encadeia recibos pelo hash do bloco anterior de cada nó. Cada participante assina com a identidade P-256 do nó o resumo da negociação concluída. A movimentação de USDC usa separadamente a chave secp256k1 da carteira. O par de assinaturas circula na malha, com IDs e hashes, sem divulgar o código PIX ou as credenciais. A janela distribuída mantém até 2.048 blocos por perfil e compartilha os oito mais recentes ao conectar. Cada conta preserva seus próprios comprovantes. A rede não realiza consenso global nem garante que todos os nós tenham o mesmo histórico.

O registro cifrado do diário tem sequência e hash verificados contra um marcador atualizado atomicamente no IndexedDB. Uma troca isolada de registro é detectada. Quem substituir ou apagar todo o perfil, incluindo os marcadores, pode contornar a proteção local. Não execute código de terceiros na mesma origem.

### Versão e carteira da comissão

Execute `node tools/sign-release.mjs` somente ao preparar uma distribuição. Distribua todos os arquivos e o mesmo `p2p/release.json`, preservando os bytes. Mantenha a configuração de distribuição comum e prefira escolher o bootstrap de cada instalação na tela P2P. Uma mudança inclusive em `p2p/config.js` altera o manifesto. O utilitário preserva uma assinatura válida quando os arquivos não mudaram. Ele usa uma chave ECDSA P-256 efêmera e não grava a chave privada. A assinatura cobre a lista de hashes SHA-256. Cada cliente verifica os arquivos web ao votar, com cache em memória de um minuto. O bootstrap verifica seus arquivos PHP. Após uma mudança de versão, recarregue as abas.

Na abertura e antes de autorizar a saída de USDC, cada participante consulta até três vizinhos autenticados e o bootstrap em uso. Os votos dos nós são assinados com desafio da negociação, prazo de 90 segundos e prova de trabalho. A segunda rodada inclui o resumo do acordo. Cada participante verifica diretamente os bootstraps elegíveis e a resposta ao desafio, sem encaminhar credenciais, valores ou QR. Cada identidade de nó ou origem de bootstrap vale um voto. Os negociantes não contam como testemunhas.

Os dois dispositivos precisam concordar com a versão e com a carteira fixa. É obrigatório pelo menos um voto externo. Os votos conferem o par versão e comissão. Em empate, contam os votos dos nós. Persistindo o empate, prevalece a posição do pagador de USDC. A maioria nunca pode redirecionar uma comissão. Conjuntos de evidências divergentes, carteira alterada e falta de quórum impedem a autorização. Os votos ficam no diário cifrado da negociação.

O manifesto assinado inclui a sequência de hashes das versões anteriores. A última versão aceita pela rede fica no IndexedDB. A validação de continuidade rejeita retrocessos e bifurcações fora do histórico visto localmente. Uma instalação nova depende do primeiro consenso. O sorteio de testemunhas usa aleatoriedade criptográfica e favorece histórico auditado e diversidade. Vizinhos que aparecem juntos em pelo menos cinco rodadas e coincidem em pelo menos 80% das participações têm menor probabilidade de seleção conjunta. A repetição sozinha não comprova fraude.

O destino da comissão nunca vem da rede. O endereço `0x2994468a60f4843986bc0c7C604d2478aD7bDB46` está fixo no cliente, no bootstrap e no manifesto assinado, e o checksum EIP-55 é conferido ao carregar o módulo de assinatura. O plano assinado não carrega o destino: o assinador sempre usa a constante, e o recebedor confere na Celo que a comissão chegou nessa carteira antes de assinar o recibo. Os votos só podem confirmar ou bloquear uma negociação. Um nó que assina um voto com outra carteira gera prova verificável, é bloqueado e a prova circula na malha.

Cada ponta assina uma declaração da carteira fixa para a ordem. Uma assinatura válida que redireciona explicitamente a comissão sob a regra vigente constitui prova verificável de infração e bloqueia o nó. Quedas, atrasos, votos ausentes e falhas de RPC não geram essa penalidade.

A chave pública da distribuição está no próprio manifesto. A confiança vem da rede e não identifica um editor oficial. Quem controla o cliente pode remover as verificações locais. Uma rede isolada com identidades controladas pelo mesmo operador pode apresentar outra versão. Nenhum desses mecanismos obriga dois clientes modificados a pagar a comissão.

### Instalação e denúncias públicas

A carteira assina um vínculo com uma chave de instalação aleatória e não exportável, separada da chave de transporte. A instalação assina uma prova para cada pedido e par. O diário do outro participante registra o identificador e a carteira verificada. Mesmo trocando o ID P2P, o reuso de carteira ou instalação já associada localmente a um nó bloqueado impede uma nova negociação. Isso pode afetar contas que compartilham um perfil de navegador. Limpar os dados, usar outra carteira e trocar de perfil pode contornar a associação. Não há coleta de identificadores físicos.

Falhas e fraudes são registradas automaticamente, sem botão: cada ordem falha conta para o bloqueio local, e o mediador que não entrega em 6 h ou que retira o saldo prometido é denunciado na rede sozinho. No escrow, a caução do mediador que não cumpre o prazo vai para o cliente pelo próprio contrato. Relatos com descrição publicados por versões anteriores continuam visíveis no painel.

Acesse [fraudes.html](fraudes.html) diretamente. A página usa sua própria identidade P2P e recebe relatos por WebRTC. Ela valida as assinaturas e o compromisso com os valores e a carteira do reclamante. A descrição é exibida como texto em um iframe sem scripts e sem origem compartilhada. O painel mantém até 512 relatos no IndexedDB público do navegador e consulta outros nós em páginas. O nome e as credenciais da conta, a chave privada, a identificação da instalação e o BR Code ficam fora do relato. A existência de uma negociação assinada não comprova fraude nem prejuízo. Confira o extrato e evidências independentes antes de qualquer reembolso manual. A página não envia valores. Relatos podem persistir em outros dispositivos e não há garantia de disponibilidade ou de remoção global.

### Hospedagem

Reserve uma origem HTTPS exclusiva para o aplicativo. Para separar totalmente o acesso ao IndexedDB, publique o painel em outra origem e direcione o público para ela. Subpastas no mesmo domínio, protocolo e porta compartilham permissões. O isolamento do conteúdo dos relatos e a identidade independente continuam ativos na instalação local, mas o código da página principal do painel ainda tem os privilégios da origem que o serve. Mudar a origem da carteira de um usuário existente deixa os dados locais na origem antiga.

No Apache com `mod_headers` e leitura de `.htaccess` habilitados, publique o arquivo [de cabeçalhos](.htaccess) na raiz do aplicativo. Em outra hospedagem, configure os mesmos cabeçalhos HTTP nas páginas de entrada. Confira especialmente `Content-Security-Policy: frame-ancestors 'none'` e `X-Frame-Options: DENY`, conforme a [orientação da OWASP para impedir a sobreposição de telas](https://cheatsheetseries.owasp.org/cheatsheets/Clickjacking_Defense_Cheat_Sheet.html). O JavaScript também interrompe a abertura dentro de frames antes de iniciar o nó.

### Bloqueio local

A conta bloqueia novas negociações com o mesmo nó após **3 tentativas consecutivas com falha**. Uma operação concluída com esse nó zera a sequência. O histórico de outros nós é independente. Uma reversão definitiva verificada na Celo ou uma falha registrada pelo usuário conta uma vez por negociação. Uma denúncia sobre uma ordem já classificada como falha não soma outra tentativa. A sequência segue a ordem dos resultados, inclusive quando o usuário relata mais tarde um problema em uma operação antiga.

Erro de senha, perda de conexão, consulta repetida, expiração e espera de confirmação não contam automaticamente como falha. A recuperação de uma operação pendente pode concluir a transferência e zerar a sequência. O aplicativo recalcula os bloqueios antigos a partir das falhas e denúncias locais associadas a negociações identificáveis no IndexedDB.

### Reputação na rede

Cada perfil calcula, para cada nó, a proporção de **transações denunciadas com recibo bilateral** sobre o total de transações conhecidas com recibo bilateral. O cálculo usa IDs distintos e inclui os comprovantes locais, os blocos recebidos e os recibos anexados às denúncias. O mesmo ID entra uma vez no total e, quando aplicável, uma vez no número de transações denunciadas. Uma denúncia com apenas o vínculo assinado gera um alerta separado.

O bloqueio por reputação requer as três condições simultaneamente.

- Pelo menos **10 transações** com recibos bilaterais.
- Denúncias válidas de pelo menos **3 nós distintos**.
- Pelo menos **10%** das transações denunciadas, sem arredondamento na decisão.

Assim, com três denunciantes distintos, 3 transações denunciadas em 30 atingem o limite. Se chegar mais um recibo válido sem denúncia, 3 em 31 ficam abaixo do limite e a restrição por reputação é removida. Cada perfil pode ter uma amostra diferente. O bloqueio local e a prova de assinaturas conflitantes permanecem independentes. Uma prova criptográfica de duas confirmações incompatíveis para a mesma negociação continua gerando bloqueio imediato.

Os bloqueios por sequência e por porcentagem impedem novas negociações. A conciliação de envios autorizados e a entrega de USDC de um PIX já emitido continuam disponíveis. Os IDs são por instalação. Conluio, criação de novas identidades e falsas denúncias continuam possíveis. O bloqueio não desfaz transferências nem substitui a conciliação bancária.

## Validação local

- `node tests/prices.mjs` cobre preços, conversão e limiares da senha. `node tests/payments.mjs --api` cobre cobrança, confirmação pela API, idempotência e consulta dos recibos com liquidação simulada.

- Com o Apache local ativo, execute `node tests/distribution.mjs` para conferir os arquivos entregues em `http://localhost/Zypay2/`, as páginas de entrada, os cabeçalhos e a correspondência entre manifesto, voto do PHP e carteira da comissão. O teste não lê credenciais nem publica pagamentos.
- `node tests/page.mjs` confere a separação do painel, o bloqueio de frames e a recuperação se a conexão cair no meio da verificação da versão.

- `node tests/hardening.mjs` cobre seleção de testemunhas, continuidade de versão, limites e finalidade.
- `node tests/authorization.mjs` cobre a senha de transações, a autorização do Asaas, a proteção da chave e alterações do diário.
- `node tests/payments.mjs --background` e `node tests/payments.mjs --resume` simulam o bloqueio automático e a retomada depois de recarregar. `--background` também confere que a oferta do mediador com a sessão expirada aceita uma negociação nova. Os serviços financeiros são simulados.
- `node tests/payment-security.mjs` verifica votação, manifesto, adulteração da carteira de reembolso e divergências de RPC.
- `node tests/certification.mjs` testa dois bootstraps PHP, provas da instalação, assinatura e tentativas de reutilização de votos.
- `node tests/payments.mjs --stop` interrompe a simulação antes da liberação do restante em USDC.
- `node tests/commission.mjs` confere a carteira fixa da comissão no cliente e no PHP, o checksum, a recusa de campos injetados no plano e a prova contra votos com outra carteira.
- `node tests/liquidity.mjs` confere o teste mínimo da transferência direta, o saldo exigido antes de cada etapa e a detecção de saque após o teste, sem rede.
- `node tests/payments.mjs --liquidity` e `node tests/payments.mjs --pix-liquidity` simulam o saque após o teste na transferência direta e no recebimento PIX, com denúncia automática.
- `node tests/payment-rules.mjs` confere cálculos, códigos, seleção, assinaturas, denúncias, rede, saldo e recibos.
- `node tests/reputation.mjs` confere os limites de reputação, a deduplicação de recibos, a recuperação da taxa, a sequência por nó e a migração dos bloqueios anteriores.
- `node tests/payment-mesh.mjs` negocia uma cobrança entre dois participantes sem canal direto inicial, ambos com cinco conexões na malha de sete perfis.
- `node tests/payments.mjs` usa dois perfis temporários do Chrome, PHP, IndexedDB e WebRTC. Celo, Woovi e NFC são simulados. O QR gerado é decodificado a partir dos pixels.
- `node tests/payment-routes.mjs` verifica roteamento, falhas e respostas simuladas do Asaas. Apenas pedidos deliberadamente inválidos chegam ao PHP na validação das operações PIX.
- As bibliotecas locais de QR são `qrcode-generator` 2.0.4, sob licença MIT, e `jsQR` 1.4.0, sob licença Apache-2.0.

## Importar saldo de carteira externa

Em Configurações → Carteira, o painel "Importar de carteira externa" recebe o endereço e a chave privada de outra carteira USDC na Celo e transfere todo o saldo USDC dela para a carteira Zypay, em uma única transação (`payments/celo.js`: `sweepQuote`, `signSweep`, `sweepReceipt`).

- O gás é pago em USDC pelo adaptador (transação CIP-64, tipo 0x7b), então a carteira externa não precisa de CELO. O valor enviado é o saldo menos a taxa máxima; a sobra da taxa não usada fica como resíduo na carteira externa.
- A chave é conferida contra o endereço informado, usada só na memória da aba para assinar e apagada logo depois. Não é salva, não entra no backup e não passa pela rede P2P; só a transação assinada vai aos servidores RPC da Celo.
- Não há comissão Zypay nessa operação: é uma transferência entre carteiras do próprio usuário.
