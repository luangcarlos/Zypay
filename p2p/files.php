<?php
declare(strict_types=1);

// Todos os nomes neste módulo são constantes ou prefixos de hashes validados.
function storageRoot(): string
{
    static $root;
    if (isset($root)) return $root;
    $path = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'zy2-v2-' . hash('sha256', __DIR__ . ':' . $_SERVER['SERVER_PORT']);
    check(!is_link($path) && (is_dir($path) || @mkdir($path, 0700) || is_dir($path)), 503);
    return $root = $path . DIRECTORY_SEPARATOR;
}

// Uma trava por segmento. O estado transitório pode ser recriado. Um arquivo
// ilegível falha de forma fechada, sem ignorar o controle de repetição.
function segment(string $name, ?callable $mutate = null): array
{
    $path = storageRoot() . $name . '.json';
    if (!$mutate && !is_file($path)) return [];
    $file = @fopen($path, $mutate ? 'c+b' : 'rb');
    check($file !== false && flock($file, $mutate ? LOCK_EX : LOCK_SH), 503);
    try {
        $raw = stream_get_contents($file);
        $rows = $raw === '' ? [] : json_decode((string)$raw, true);
        check(is_array($rows), 503);
        if ($mutate) {
            $before = $rows;
            $mutate($rows);
            if ($rows !== $before) {
                $data = json_encode($rows, JSON_UNESCAPED_SLASHES);
                check(is_string($data) && rewind($file) && fwrite($file, $data) === strlen($data)
                    && (strlen($data) >= strlen($raw) || ftruncate($file, strlen($data))) && fflush($file), 503);
            }
        }
        return $rows;
    } finally {
        flock($file, LOCK_UN);
        fclose($file);
    }
}

function configuredLimit(string $name, int $default): int
{
    $value = getenv($name);
    return is_string($value) && ctype_digit($value) ? max(1, min((int)$value, 100000)) : $default;
}

function remoteGroup(): string
{
    $ip = inet_pton($_SERVER['REMOTE_ADDR'] ?? '');
    check($ip !== false, 403);
    // Uma rede IPv6 /64 divide a mesma cota. Cabeçalhos do cliente não definem o IP.
    return hash('sha256', strlen($ip) === 16 ? substr($ip, 0, 8) : $ip);
}

function throttle(): never
{
    header('Retry-After: 5');
    reply(429);
}

function consume(array &$entry, int $now, int $capacity, int $period): void
{
    $elapsed = max(0, $now - ($entry['at'] ?? $now));
    $tokens = min($capacity, ($entry['tokens'] ?? $capacity) + $elapsed * $capacity / $period);
    if ($tokens < 1) throttle();
    $entry['tokens'] = $tokens - 1;
    $entry['at'] = $now;
}

// Antes de fazer trabalho criptográfico e, separadamente, ao admitir identidades.
function checkSource(string $group, int $now, ?string $newId = null): void
{
    $join = $newId !== null;
    $name = ($join ? 'joins-' : 'ip-') . substr($group, 0, 2);
    segment($name, function (&$rows) use ($group, $now, $join, $newId) {
        $rows = array_filter($rows, fn($r) => $r['at'] > $now - 120000);
        if (!isset($rows[$group]) && count($rows) >= 1024) throttle();
        $row = $rows[$group] ?? [];
        if ($join) {
            $row['known'] = array_filter($row['known'] ?? [], fn($t) => $t > $now - 60000);
            if (isset($row['known'][$newId])) return;
            consume($row, $now, configuredLimit('ZYPAY_JOIN_BURST', 24), 60000);
            $row['known'][$newId] = $now;
        } else {
            consume($row, $now, configuredLimit('ZYPAY_IP_BURST', 120), 5000);
        }
        $rows[$group] = $row;
    });
}

function checkSender(string $id, string $nonce, int $time, int $now): void
{
    segment('auth-' . substr($id, 0, 2), function (&$rows) use ($id, $nonce, $time, $now) {
        $rows = array_filter($rows, fn($r) => $r['at'] > $now - 120000);
        if (!isset($rows[$id]) && count($rows) >= 256) throttle();
        $entry = $rows[$id] ?? [];
        $entry['used'] = array_filter($entry['used'] ?? [], fn($t) => $t > $now - 60000);
        check(!isset($entry['used'][$nonce]), 409);
        consume($entry, $now, 48, 10000);
        $entry['used'][$nonce] = $time;
        $rows[$id] = $entry;
    });
}

const PARTITIONS = 32;
const PAGE_SIZE = 128;
const PRESENCE_MS = 35000;

function partition(string $id): int
{
    return intdiv(hexdec(substr($id, 0, 2)), 256 / PARTITIONS);
}

function present(string $id, int $now): bool
{
    $peers = segment('peers-' . partition($id));
    return ($peers[$id]['seen'] ?? 0) > $now - PRESENCE_MS;
}

function registerNode(array $card, string $session, int $now, string $group): void
{
    $id = $card['id'];
    if (!present($id, $now)) checkSource($group, $now, $id);
    segment('peers-' . partition($id), function (&$peers) use ($id, $card, $session, $now) {
        $peers = array_filter($peers, fn($p) => $p['seen'] > $now - PRESENCE_MS);
        check(isset($peers[$id]) || count($peers) < 256, 503);
        $old = $peers[$id] ?? null;
        $updated = $old && $old['card'] === $card ? $old['updated'] : $now;
        $peers[$id] = ['card' => $card, 'session' => $session, 'seen' => $now, 'updated' => $updated];
    });
}

// Cursor por ID, independente de inserções ou saídas nas páginas anteriores.
// Em ciclos posteriores, só os anúncios alterados precisam da chave e assinatura.
function directoryPage(string $self, string $after, int $since, int $now): array
{
    $cards = $ids = [];
    $last = null;
    for ($i = $after === '' ? 0 : partition($after); $i < PARTITIONS; ++$i) {
        $peers = segment('peers-' . $i);
        ksort($peers, SORT_STRING);
        foreach ($peers as $id => $entry) {
            if ($id === $self || strcmp($id, $after) <= 0 || $entry['seen'] <= $now - PRESENCE_MS) continue;
            if (count($ids) === PAGE_SIZE) return ['ids' => $ids, 'peers' => $cards, 'next' => $last];
            $ids[] = $last = $id;
            if ($entry['updated'] >= $since) $cards[] = $entry['card'];
        }
    }
    return ['ids' => $ids, 'peers' => $cards, 'next' => null];
}

// Cada caixa é isolada por destino. Só se grava quando há movimento ou expiração.
function mailbox(string $to, callable $fn, bool $write = false): void
{
    $now = (int) floor(microtime(true) * 1000);
    $name = 'box-' . substr($to, 0, 3);
    if (!$write && !is_file(storageRoot() . $name . '.json')) {
        $empty = ['signals' => [], 'messages' => []];
        $fn($empty);
        return;
    }
    segment($name, function (&$boxes) use ($to, $fn, $now) {
        foreach ($boxes as $id => $box) {
            foreach ($box as $kind => $items) {
                $boxes[$id][$kind] = array_filter($items, fn($m) => $m['expires'] > $now);
            }
            if (!$boxes[$id]['signals'] && !$boxes[$id]['messages']) unset($boxes[$id]);
        }
        $inbox = $boxes[$to] ?? ['signals' => [], 'messages' => []];
        $fn($inbox);
        if ($inbox['signals'] || $inbox['messages']) {
            check(isset($boxes[$to]) || count($boxes) < 16, 503);
            $boxes[$to] = $inbox;
        }
        else unset($boxes[$to]);
    });
}
