<?php
declare(strict_types=1);

ini_set('display_errors', '0');
require_once __DIR__ . '/files.php';
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
// A resposta é só dado: nunca pode ser interpretada como página, script ou estilo.
header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
header('Referrer-Policy: no-referrer');
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');
header('Access-Control-Max-Age: 600');

function reply(int $status, array $data = []): never
{
    http_response_code($status);
    // Filtro de saída: textos sem caracteres de controle e com <, >, &, ' e " escapados no JSON.
    if ($status !== 204) echo json_encode(['v' => 1, 'ok' => $status === 200] + cleanOutput($data),
        JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

// Caracteres que nunca entram nem saem: controle (menos tab e quebras), inversões
// bidirecionais que disfarçam texto na tela, BOM e os sinais de marcação < e >.
const ZY_FORBIDDEN = '/[\x{0000}-\x{0008}\x{000B}\x{000C}\x{000E}-\x{001F}\x{007F}-\x{009F}\x{202A}-\x{202E}\x{2066}-\x{2069}\x{FEFF}<>]/u';

// Filtro de entrada: recusa (400) qualquer texto ou chave fora da regra, em qualquer nível.
function filterInput(mixed $value, int $depth = 0): mixed
{
    check($depth <= 32);
    if (is_string($value)) {
        check(preg_match(ZY_FORBIDDEN, $value) === 0);
    } elseif (is_array($value)) {
        foreach ($value as $key => $item) {
            check(!is_string($key) || (preg_match(ZY_FORBIDDEN, $key) === 0
                && !in_array($key, ['__proto__', 'constructor', 'prototype'], true)));
            filterInput($item, $depth + 1);
        }
    }
    return $value;
}

// Filtro de saída: remove os caracteres proibidos dos textos (os dados do próprio
// servidor já passam limpos; o que vem de terceiros, como o Asaas, é limpo aqui).
function cleanOutput(mixed $value, int $depth = 0): mixed
{
    if ($depth > 32) return null;
    if (is_string($value)) {
        $clean = preg_replace(ZY_FORBIDDEN, '', $value);
        return is_string($clean) ? $clean : '';
    }
    if (is_array($value)) {
        foreach ($value as $key => $item) $value[$key] = cleanOutput($item, $depth + 1);
    }
    return $value;
}

function check(bool $condition, int $code = 400): void
{
    if (!$condition) reply($code);
}

function validId(mixed $id): bool
{
    return is_string($id) && preg_match('/^[a-f0-9]{64}$/D', $id) === 1;
}

function binary(mixed $s, int $length): string
{
    check(is_string($s) && strlen($s) <= 128);
    $bin = base64_decode($s, true);
    check(is_string($bin) && strlen($bin) === $length && base64_encode($bin) === $s);
    return $bin;
}

function readEnvelope(): array
{
    $secure = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    $host = strtolower($_SERVER['HTTP_HOST'] ?? '');
    // A terminação TLS externa exige configuração explícita da instalação.
    // O proxy deve substituir o cabeçalho que recebeu do cliente, nunca concatená-lo.
    if (!$secure && ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https') {
        $proxy = $_SERVER['REMOTE_ADDR'] ?? '';
        $proxies = array_map('trim', explode(',', (string)getenv('ZYPAY_TLS_PROXIES')));
        $hosts = array_map('trim', explode(',', strtolower((string)getenv('ZYPAY_TLS_HOSTS'))));
        $secure = $proxy !== '' && $host !== '' && in_array($proxy, $proxies, true)
            && in_array($host, $hosts, true);
    }
    $local = in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)
        && preg_match('/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/D', $host);
    check($secure || $local, 403);
    if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') reply(204);
    check($_SERVER['REQUEST_METHOD'] === 'POST', 405);
    check(strtolower(trim(explode(';', $_SERVER['CONTENT_TYPE'] ?? '')[0])) === 'application/json', 415);
    check((int)($_SERVER['CONTENT_LENGTH'] ?? 0) <= 60000, 413);
    $now = (int)floor(microtime(true) * 1000);
    $url = ($secure ? 'https://' : 'http://') . $host . $_SERVER['REQUEST_URI'];
    $group = remoteGroup();
    checkSource($group, $now);
    $raw = file_get_contents('php://input', false, null, 0, 60001);
    check(is_string($raw) && strlen($raw) <= 60000, 413);
    $envelope = json_decode($raw, true, 8);
    check(is_array($envelope));
    filterInput($envelope);
    return [$envelope,$now,$url,$group];
}
