# Guia de interface do Zypay

Regras para manter todas as telas iguais no visual, no funcionamento e nos textos.
Vale para o app web, o PWA e o Android (que usa a mesma página).

## 1. Onde fica cada coisa

| O quê | Onde |
|---|---|
| Folha de estilo (única) | `assets/css/app.css`, em camadas comentadas (carregada pelo `index.php` com hash SRI; rode `node tools/sign-release.mjs` após editar) |
| Imagens | `assets/img/` (nunca base64 dentro das páginas) |
| Filtro de dados | `pwa/filter.js`: todo HTML que entra na tela e todo dado de rede passam por ele |
| Páginas de erro | `erro.php` (lógica), `views/erro.php` (HTML), `assets/css/erro.css` |
| Componentes, estados, ícones e textos padrão | `pwa/kit.js` |
| Telas da conta (Início, Extrato, Conta, Configurações, Notificações) | `main.js` |
| Telas de pagamento (Zypay, PIX, Mercado, ordens) | `payments/ui.js` |
| Integrações bancárias | `integrations/ui.js` |

Não existe outro arquivo `.css`, e isso é proposital: as versões já instaladas só aceitam
arquivos `.js`, `.php`, `.html`, `.webmanifest` e `.png` no release assinado. Um `.css`
novo faria esses aparelhos recusarem a atualização.

## 2. Folha de estilo

- A ordem das camadas importa: cada camada pode refinar a anterior.
  1. Base · 2. Sistema unificado (mobile-first) · 3. Acabamento · 4. Refinamentos ·
  5. Extrato em cartões · 6. Componentes compartilhados.
- Estilo novo entra na camada do assunto, com um comentário `/* --- Assunto: ... --- */`.
- Cores sempre por variável: `--primary`, `--ink`, `--muted`, `--surface`, `--bg`, `--line`,
  `--good`, `--bad`, `--warn`, `--danger`. Os temas claro e escuro trocam só as variáveis.
- Medidas por variável quando existirem: `--radius`, `--card-radius`, `--space`, `--control`, `--gutter`.
- Nada de `style="..."` montado no JavaScript, salvo mostrar/esconder (`display`).

## 3. Componentes (pwa/kit.js)

| Componente | Uso |
|---|---|
| `icon(nome)` | Todos os ícones (traço 1,8, cor do texto) |
| `flow(voltar, miolo)` | Esqueleto de toda etapa de fluxo (ver item 5) |
| `backLink(ação)` | Botão "‹ Voltar" |
| `line(rótulo, valor)` | Linha rótulo/valor do Conferir e do comprovante |
| `hexValue(v)` | Endereço/hash encurtado (`0x5aE6…E93D`) com botão de copiar |
| `button(ação, título, estilo)` | Botões: `primary` (um por tela), `secondary`, `link` |
| `emptyState(ícone, título, frase)` | Lista vazia ou carregando |
| `stateBadge(chave)` | Selo de estado (item 4) |
| `feedback(elemento, mensagem, ok)` | Mensagem dentro de formulário (item 3) |
| `esc(texto)` | Escapar todo texto que veio do usuário ou da rede |

Antes de criar uma peça nova, procure no kit. Se duas telas precisam da mesma peça, ela vai para o kit.

## 4. Estados

Um nome, um ícone e uma cor para cada situação, em todas as telas (Início, Extrato, comprovante e Notificações):

| Chave | Nome na tela | Cor |
|---|---|---|
| `done` | Concluído | verde |
| `pending` | Em andamento | amarelo |
| `failed` | Falhou | vermelho |
| `expired` | Prazo encerrado | cinza |
| `cancelled` | Cancelado | cinza |
| `reversed` | Estornado | azul |
| `dispute` | Em contestação | amarelo |
| `paid` | PIX informado como pago | amarelo |

Classes: `tx-<chave>` no selo e `st-<chave>` na linha ou no cartão. Estado novo: acrescente em
`STATES` (pwa/kit.js) e as cores nas camadas 4 e 5 da folha de estilo.

## 5. Feedback

| Situação | Peça | Exemplo |
|---|---|---|
| Operação com etapas (transferir, PIX) | Janela de processamento (`payments/ui.js`, `processing`) | "Etapa 2 de 4" → "Concluído" |
| Confirmação curta | Aviso flutuante (`toastVisual`) | "Copiado." |
| Erro ou acerto num formulário | `feedback()` dentro do formulário | "Senha incorreta." |
| Pergunta antes de algo sem volta | Janela de confirmação (`askVisual`) | "Remover a carteira?" |

Regras: o motivo técnico de um erro nunca aparece na janela, só em "Ver logs do erro".
Erros passageiros que o app tenta de novo sozinho não aparecem.

## 6. Fluxos

Toda etapa de Pagar, Receber, PIX, Mercado e Conta tem o mesmo esqueleto, montado por `flow()`:

1. `‹ Voltar` (sempre leva à etapa anterior)
2. Cartão com título `h2`
3. Uma frase curta dizendo o que fazer
4. Conteúdo ou formulário
5. Botão principal (um só), depois os secundários
6. Área de erro (`#payError`) por último

Sem botões que só recarregam a mesma tela: o motor de pagamentos avança as ordens sozinho a
cada 10 segundos e a tela se atualiza.

## 7. Textos

- Português do Brasil, frases curtas, no presente, falando com a pessoa ("Cole o código PIX").
- Botões com verbo no infinitivo: "Transferir", "Copiar código", "Salvar backup".
- Título da janela de resultado: "Concluído" ou "Não foi possível concluir".
- Valores: `R$ 1,00 · 0,182816 USDC`. Datas: `18/12/2026, 15:24:00`.
- Endereços e hashes sempre encurtados com botão de copiar.
- Sem jargão na tela (nada de "nonce", "RPC", "hash" fora do comprovante).
- Textos repetidos ficam em `TEXT` (pwa/kit.js): use a constante em vez de digitar de novo.
- Nomes fixos: "Mercado", "Extrato", "Notificações", "Configurações", "mediador", "Contrato",
  "Gás", "Comissão", "Saldo", "Carteira".
