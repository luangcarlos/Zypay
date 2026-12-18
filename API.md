# API do Zypay

## Instalação e uso

1. Para hospedar apenas a API, extraia `Zypay-api.zip` em uma raiz HTTPS com PHP 8.1 ou superior. Preserve `api/` e `p2p/`, incluindo os auxiliares `http.php`, `files.php` e `api.php`. O endpoint é `/api/index.php`. O pacote não publica um bootstrap de descoberta. Use um diretório temporário privado fora da raiz pública, com escrita e travas compartilhadas entre os processos. Também é possível usar a distribuição completa ou apontar para `/p2p/bootstrap.php` em uma instalação atualizada.
2. Marque ao menos um bootstrap como confiável em **Configurações → Rede P2P**. A API só funciona em bootstraps confiáveis. Depois abra **Configurações → API** e confirme com a senha de acesso e, se configurada, a de transações. A tela mostra os endereços da API (um por bootstrap confiável). Copie a credencial e os endereços para o cofre de segredos do seu servidor. Com mais de um bootstrap confiável, o aplicativo atende em todos e o cliente JavaScript troca sozinho para o próximo quando um sai do ar.
3. Use o módulo ES [api/client.js](api/client.js) no seu servidor JavaScript com Web Crypto e fetch. O arquivo é independente e pode ser copiado junto com a integração. O cliente e o aplicativo precisam usar a mesma URL final. Mantenha a chave fora de páginas públicas, parâmetros de URL, histórico, registros e repositórios.
4. Mantenha uma aba da carteira conectada e desbloqueada para receber novas solicitações. O PHP não possui a carteira, as senhas ou um processo de assinatura. Quando a aba é bloqueada, a API pausa. As operações já assinadas podem prosseguir enquanto o navegador permitir. Um bootstrap sem o aplicativo disponível não consegue movimentar saldo.

### Exemplo em PHP

O cliente [api/Client.php](api/Client.php) precisa de PHP 8.1 ou superior com cURL e OpenSSL. Use a URL completa, incluindo `/api/index.php` ou `/p2p/bootstrap.php`. As chamadas são síncronas. Execute o cliente em um processo separado quando usar o servidor de desenvolvimento do PHP, que pode atender apenas um pedido de cada vez.

```php
require 'api/Client.php';
$api = new \Zypay\Client(getenv('ZYPAY_URL'), getenv('ZYPAY_KEY'));
$saldo = $api->request('saldo');
$cobranca = $api->request('receber', ['tipo'=>'zypay', 'centavos'=>1500], 'pedido-loja-001');
$estado = $api->request('transacao', ['id'=>$cobranca['id']]);
```

Para solicitar um pagamento, use `request('pagar', ['tipo'=>'zypay', 'codigo'=>$codigo, 'centavos'=>1500], $chaveDoPedido)`. A confirmação da ordem aprovada usa `request('confirmar', ['id'=>$id])`. As demais ações são `cotacao`, `extrato` com `offset`, `consultar_codigo` com `codigo` e `operacao` com `key`.

### Exemplo em JavaScript

```js
import { zypay } from './api/client.js'

// Um endereço ou a lista dos bootstraps confiáveis, separados por vírgula na variável.
const api = zypay(process.env.ZYPAY_URL.split(','), process.env.ZYPAY_KEY)
const saldo = await api.saldo()
const cotacao = await api.cotacao()

// R$ 15,00. Grave o identificador da compra antes da chamada.
const cobranca = await api.receber(1500, 'pedido-loja-001')
const codigo = cobranca.codigo
const resultado = await api.transacao(cobranca.id)
if (resultado.concluida) {
  // Confira também o ID, o valor e a carteira esperada antes de liberar o produto.
}
```

Uma conta diferente pode conferir o código e solicitar o pagamento.

```js
const dados = await api.consultarCodigo(codigo)
// Compare destino e valor com os do pedido, obtidos de forma independente.
if (dados.destino !== destinoEsperado || dados.centavos !== 1500) throw Error('Dados divergentes')
const pedido = await api.pagar(codigo, 'pagamento-loja-001', 1500)
const estado = await api.transacao(pedido.id)
if (estado.status === 'autorizada') await api.confirmar(pedido.id)
```

Em **Transferências → Em andamento**, confira a ordem identificada como **API** e selecione **Conferir valor e taxas**. É possível concluir o envio ali ou marcar **Aguardar a API confirmar esta ordem** antes de autorizar. Na segunda opção, chame `confirmar` até o horário `autoriza_ate`. Cada autorização vale para uma única ordem e para a cotação apresentada, por até um minuto. Ela é descartada ao cancelar, bloquear a conta, mudar a credencial, recarregar a página ou encerrar a sessão. O cliente da API nunca precisa receber as senhas. Uma ordem em processamento ainda pode falhar. Consulte `transacao` antes de considerar o pagamento concluído.

## Operações

| Método | Retorno ou efeito |
| --- | --- |
| `saldo()` | Endereço público, `centavos` estimados, `usdc_micro` e cotação |
| `cotacao()` | `price` em milionésimos de real por USDC, fonte e horário |
| `receber(centavos, chave, tipo)` | Cria cobrança com ID, validade e código. O tipo padrão é `zypay` |
| `consultarCodigo(codigo)` | Decodifica o código localmente. Confira o destino antes de solicitar o pagamento |
| `pagar(codigo, chave, centavos, tipo)` | Solicita uma ordem com o valor conferido. O tipo padrão é `zypay` |
| `confirmar(id)` | Executa uma autorização específica já concedida. Repetições consultam a ordem já assinada |
| `transacao(id)` | Status, indicador `concluida`, valores, horários, hashes existentes e código se aplicável |
| `operacao(chave)` | Localiza uma solicitação pela chave de idempotência após uma interrupção |
| `extrato(offset)` | Até dez registros a partir da posição informada, começando em zero |

Valores monetários são inteiros. Use centavos para reais e milionésimos para USDC. Datas usam milissegundos desde a época Unix. A referência de preço em reais é informativa e as taxas são liquidadas em USDC. Os métodos `receber` e `pagar` aceitam `'zypay'` ou `'pix'` como tipo e seguem as mesmas regras do aplicativo:

- **Zypay**: confere o saldo USDC livre (o saldo congelado nas suas ofertas do Mercado não sai) e transfere o valor e a comissão, sem envio de teste entre versões atuais.
- **Receber PIX** (`receber` com `tipo:'pix'`): confere a oferta do Mercado, a instituição e o saldo USDC do mediador, espera o mediador travar o USDC no escrow e só então devolve o `codigo` PIX Copia e Cola com o valor integral (`etapa: 'integral'`). Apresente o código uma única vez. O mediador libera o USDC quando a instituição confirma o PIX.
- **Pagar PIX** (`pagar` com `tipo:'pix'`): confere a oferta, a instituição e o USDC do mediador e o seu saldo USDC livre; o mediador trava a caução e a ordem fica `aguardando_autorizacao`. Autorize em **Transferências** com **Transferir**, que trava o seu USDC no escrow; o mediador paga o PIX e marca pago. Sem PIX pago em 30 min, o USDC volta com a caução.
- As negociações com escrow trazem também `escrow` (contrato), `caucao_micro`, `comissao_micro`, `recebedor`, `banco` e `situacao`. No PIX, a comissão de 0,5% e o gás do mediador (`gas_mediador_micro`, 0,02 USDC) são pagos por quem usa o Zypay: `liquido_micro` é o que o contrato entrega e `total_cliente_micro` é quanto sai (Pagar PIX) ou entra (Receber PIX) na sua carteira. O estado `devolvida` indica que o valor voltou a quem travou. Com mediadores de versões antigas, sem escrow, o recebimento PIX ainda pode trazer a etapa `teste` de um centavo seguida de `restante`.

A confirmação na malha e no contrato não substitui a conciliação bancária do PIX.

### Repetições, estados e falhas

- Gere uma chave única por intenção de compra ou pagamento com 8 a 96 letras, números, traços ou sublinhados. Reutilize a mesma chave e os mesmos parâmetros em caso de falha. A chave é independente da credencial secreta da API.
- O diário do navegador reserva a chave antes da negociação. Uma chave associada a dados diferentes gera erro 409. Em caso de `iniciada`, `verificar`, `conciliar` ou ausência de resposta, consulte o extrato antes de qualquer novo pedido. Mantenha também um registro no sistema do comerciante. Uma restauração de dados antigos pode deixar de fora operações recentes.
- Os estados incluem `pendente`, `aguardando_autorizacao`, `autorizada`, `processando`, `expirada`, `falhou`, `devolvida` e `concluida`. Confira o campo booleano `concluida`. A existência de um hash isolado não basta.
- As operações do cliente lançam uma exceção. Quando presente, `error.status` pode indicar 400 para parâmetros, 404 para referência desconhecida, 409 para conflito ou ausência de autorização e 422 para recusa operacional. Um HTTP 429 indica limite local do servidor. O cliente aguarda cerca de 105 segundos e a fila retém envelopes por até dois minutos. Mantenha os relógios sincronizados.

## Segurança

O cliente envia POSTs JSON cifrados por AES-256-GCM. A credencial aleatória de 256 bits deriva separadamente a chave de cifragem e o identificador opaco da fila. A autenticação de cada mensagem inclui direção, URL, identificador e horário. O PHP encaminha os envelopes e pode observar metadados, interromper ou atrasar pedidos. A fila admite até 64 envelopes por canal na janela de retenção. A infraestrutura HTTPS e todos os arquivos que servem o aplicativo precisam ser confiáveis. Um operador que controla o JavaScript entregue ao usuário pode comprometer a conta.

A credencial habilita acesso ao extrato e à criação de pedidos. Em caso de exposição, revogue-a em **Configurações → API**, encerre autorizações pendentes e revise os registros. Um backup restaurado exige reativação local da API. Para trocar a chave, revogue e gere outra.

Execute `node tests/payments.mjs --api` para verificar a API com PHP e WebRTC locais e simulação financeira.
