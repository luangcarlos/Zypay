<?php
declare(strict_types=1);

// ZYPAY · PÁGINAS DE ERRO
// Só a lógica fica aqui. O HTML está em views/erro.php e o estilo em assets/css/erro.css.
// Chamado pelo .htaccess (ErrorDocument e endereços inexistentes). Pedidos da rede P2P e
// da API (p2p/ e api/) recebem JSON, nunca HTML, para os clientes seguirem funcionando.
ini_set('display_errors', '0');

const ZY_ERRORS = [
    400 => ['Pedido inválido', 'O endereço ou os dados enviados não foram aceitos. Confira e tente de novo.'],
    401 => ['Acesso não autorizado', 'Esta área exige uma identificação válida.'],
    403 => ['Acesso bloqueado', 'Você não tem permissão para abrir este endereço.'],
    404 => ['Página não encontrada', 'O endereço não existe ou foi movido. Confira o link ou volte ao início.'],
    405 => ['Método não permitido', 'Este endereço não aceita esse tipo de pedido.'],
    408 => ['Tempo esgotado', 'O servidor esperou demais pelo pedido. Tente de novo.'],
    413 => ['Pedido muito grande', 'Os dados enviados passam do limite aceito pelo servidor.'],
    429 => ['Muitas tentativas', 'Aguarde alguns instantes antes de tentar de novo.'],
    500 => ['Erro no servidor', 'Algo deu errado do nosso lado. Seus fundos continuam na sua carteira.'],
    502 => ['Servidor indisponível', 'Um serviço intermediário não respondeu. Tente de novo em instantes.'],
    503 => ['Serviço temporariamente indisponível', 'O servidor está ocupado ou em manutenção. Tente de novo em instantes.'],
    504 => ['Tempo de resposta esgotado', 'Um serviço intermediário demorou demais. Tente de novo em instantes.'],
];

$requested = $_GET['c'] ?? $_SERVER['REDIRECT_STATUS'] ?? '404';
$code = is_string($requested) && ctype_digit($requested) ? (int)$requested : 404;
if (!isset(ZY_ERRORS[$code])) $code = $code >= 500 && $code <= 599 ? 500 : 404;

// Raiz da instalação (funciona no domínio, em subdomínio e em subpasta).
$base = rtrim(str_replace('\\', '/', dirname((string)($_SERVER['SCRIPT_NAME'] ?? '/'))), '/') . '/';
$uri = (string)($_SERVER['REDIRECT_URL'] ?? $_SERVER['REQUEST_URI'] ?? '');
$path = (string)parse_url($uri, PHP_URL_PATH);
$path = str_starts_with($path, $base) ? substr($path, strlen($base)) : ltrim($path, '/');
$accept = strtolower((string)($_SERVER['HTTP_ACCEPT'] ?? ''));

http_response_code($code);
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header('X-Frame-Options: DENY');

if (preg_match('#^(p2p|api)/#', $path) === 1 || (str_contains($accept, 'application/json') && !str_contains($accept, 'text/html'))) {
    header('Content-Type: application/json; charset=utf-8');
    header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'");
    echo json_encode(['v' => 1, 'ok' => false], JSON_UNESCAPED_SLASHES);
    exit;
}

header('Content-Type: text/html; charset=utf-8');
header("Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");

// Filtro de saída: todo valor que entra no HTML passa por aqui.
function e(mixed $text): string
{
    return htmlspecialchars((string)$text, ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML5, 'UTF-8');
}

$page = [
    'code' => $code,
    'title' => ZY_ERRORS[$code][0],
    'text' => ZY_ERRORS[$code][1],
    'base' => $base,
];
require __DIR__ . '/views/erro.php';
