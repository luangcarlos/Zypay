# Escrow com caução do mediador

`ZypayEscrow.sol` guarda o USDC de uma negociação do Mercado até que as regras liberem. Não tem dono, pausa, atualização ou saque administrativo. Ninguém tem uma chave que movimente o saldo do contrato, nem o Zypay. A carteira da comissão (`0x2994468a60f4843986bc0c7C604d2478aD7bDB46`) é constante no código e a comissão mínima de 0,5% é conferida pelo contrato.

Esta pasta fica fora da distribuição assinada do app (`tools/sign-release.mjs` não a inclui). O app usa `payments/escrow.js`.

## Papéis

- **seller**: quem trava o USDC. No Receber PIX é o mediador; no Pagar PIX é o cliente.
- **buyer**: quem paga o PIX e recebe o USDC. No Receber PIX é o cliente; no Pagar PIX é o mediador, que paga o PIX ao destino.
- **mediador**: sempre trava uma caução (padrão do app: 20% do valor). Ele a perde para o outro lado se não cumprir o prazo.

## Fluxos

**Receber PIX.** O mediador chama `open` e trava USDC, comissão e caução numa transação. O cliente confere o contrato e só então paga o PIX. O contrato adianta até 0,05 USDC ao cliente para o gás (o app usa 0,02), descontado do valor final. O cliente marca "paguei" (`act MarkPaid`), por conta própria ou com assinatura retransmitida por qualquer nó. O mediador tem 6 h para liberar (`act Release`) ou contestar (`act Dispute`). Se não fizer nenhum dos dois, qualquer pessoa chama `claim` e o cliente recebe o USDC e a caução. Entregar depois do prazo também entrega a caução ao cliente. Se o cliente não marcar o pagamento em 30 min, o mediador recupera tudo com `reclaim`, menos o adiantamento.

**Pagar PIX.** O mediador chama `open` e trava só a caução. O cliente confere e trava o USDC com `fund`. O mediador paga o PIX e marca "paguei". O cliente tem 6 h para liberar ou contestar. Sem resposta, o mediador recebe com `claim`. Se o mediador não marcar o pagamento no prazo, o cliente recupera o USDC e a caução com `reclaim`. O mediador pode desistir antes do prazo sem perder a caução.

**Contestação.** O valor fica travado até que um dos lados ceda (o seller libera ou o buyer cancela) ou que os dois assinem um acordo (`settle`) dividindo o que está travado. Não existe árbitro nem prazo que libere sozinho, porque o contrato não consegue ver o PIX. Quem contesta sem razão não ganha nada, e o mediador que retém um PIX perde a caução e continua sem o USDC. As denúncias automáticas e a reputação continuam valendo.

## ZypayEscrowV2 (segurança, 18/12/2026)

`ZypayEscrowV2.sol` mantém as regras acima e fecha as falhas da auditoria de 18/12:

- **Contestação com prazo.** Cada negociação grava `disputeWindow` (de 1 h a 7 dias; o app usa 72 h). Aberta a contestação, `resolveBy = agora + disputeWindow`. Depois do prazo, qualquer pessoa chama `expire` e tudo volta a quem travou: USDC e comissão ao seller, caução ao mediador. Ninguém é penalizado (decisão do Luan). Acaba o travamento indefinido.
- **Receber PIX sem clique do cliente.** Se o PIX não cair em 30 min, o mediador contesta direto do estado `Funded` (marca `unpaid`). Durante essa contestação ele gera um código PIX novo e libera sozinho quando a instituição confirma, sem perder a caução. O cliente pode desistir (`Cancel`), inclusive por assinatura retransmitida.
- **Id da negociação amarrado às partes.** `tradeId = keccak256(salt, seller, buyer)` e `open(salt, Terms)`: um terceiro não consegue ocupar o id de outra negociação.
- `trades(id)` devolve 15 campos (os 12 da v1 mais `disputeWindow`, `resolveBy`, `unpaid`).

A v1 continua valendo para negociações já abertas e para apps sem a v2. Publicado na rede principal em 18/12/2026 pelo botão único do app (já removido), assinado pela carteira Zypay do Luan.

## Limites

- O contrato não comprova que o PIX foi pago. Ele só garante que o USDC existe, que nenhum lado o retira sozinho e que o lado que some perde.
- v1: uma contestação sem acordo deixa o valor travado indefinidamente (a v2 encerra em `disputeWindow`).
- v2: um mediador modificado pode negar um PIX pago e recuperar tudo no fim do prazo; a defesa é a reputação e a denúncia automática.
- Não foi auditado. Antes da rede principal, recomenda-se auditoria externa.

## Testes e publicação

**Sem Node:** abra `contracts/deploy.html` no navegador (por exemplo `http://localhost/Zypay2/app/contracts/deploy.html` no XAMPP). A página cria uma carteira descartável só para a testnet, mostra o saldo de CELO de teste e publica o MockUSDC e o ZypayEscrow na Celo Sepolia com o bytecode já compilado em `build/`. Ela recusa qualquer rede que não seja testnet.

Com Node:

```
cd contracts
npm install
npm test            # compila com solc 0.8.28 e roda os testes numa EVM local (ganache)
ZYPAY_DEPLOY_KEY=0x... node deploy.mjs sepolia --send   # testnet Celo Sepolia (gás em CELO de teste)
ZYPAY_DEPLOY_KEY=0x... node deploy.mjs mainnet          # mostra o custo; --send publica pagando gás em USDC
```

A Alfajores foi desativada pela Celo; a testnet atual é a Celo Sepolia (chain 11142220). Depois de publicar, preencha `deployments` em `payments/escrow.js` e assine a distribuição. Publicado na rede principal em 18/12/2026 pelo botão único do app (já removido), assinado pela carteira Zypay do Luan.

## Endereços

| Rede | ZypayEscrow | Token |
| --- | --- | --- |
| Celo Sepolia (11142220) | `0xf5f0b4b3a89dc6eff430824c9c9c8d8a418e4680` | MockUSDC `0xbad3793b6ae086bf843df9f70cb8de7e21522996` |
| Celo (42220), v2 | `0x5e2275efb4fa258f5c38344f6bfa981f1300afae` | USDC nativo (publicado em 18/12/2026, tx `0x33f8c5772b7de078c9b95788a36fa0a48e61d35e77f7aefc4f34dc7f1f1f2987`) |
| Celo (42220), v1 | `0x4a323aeb706846798f871f722af222a34775ac0a` | USDC nativo (publicado em 18/12/2026, tx `0x2912ec79dc48db717c669f7dd2dfaa37ecdf2114032b25dce96e2fa3e9e0af3e`) |

Transações da Celo Sepolia: `0xa83814c836b2a72070edb40c7a632082ccfb165b17860a2917930d9521c7fbf1` (MockUSDC) e `0x3e409f93ce006a9ccae1eb5e133234bdb4287338ae838e03a3f12057b344f999` (escrow).
