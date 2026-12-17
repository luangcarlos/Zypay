<?php
declare(strict_types=1);

// Todos os nomes neste módulo são constantes ou prefixos de hashes validados.
function storageRoot(): string
{
    static $root;
    if (isset($root)) return $root;
    $path = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'zy2-v2-' . hash('sha256', __DIR__ . ':' . $_SERVER['SERVER_PORT']);
    check(!is_link($path) && (is_dir($path) || @mkdir($path, 0700) || is_dir($path)), 503);
    if (DIRECTORY_SEPARATOR === '/') {
        check((fileperms($path) & 0077) === 0, 503);
        if (function_exists('posix_geteuid')) check(fileowner($path) === posix_geteuid(), 503);
    }
    return $root = $path . DIRECTORY_SEPARATOR;
}

// A trava tem nome estável, inclusive durante a troca atômica do JSON.
// Só publica uma nova geração após a gravação completa no mesmo diretório.
function publishSegment(string $path, string $data, bool $durable): void
{
    $temp = $path . '.new';
    if (is_link($temp) || is_file($temp)) check(@unlink($temp), 503);
    $out = @fopen($temp, 'xb');
    check($out !== false, 503);
    $complete = false;
    try {
        $complete = @fwrite($out, $data) === strlen($data) && @fflush($out)
            && (!$durable || @fsync($out));
    } finally {
        $closed = fclose($out);
        if (!$complete || !$closed) @unlink($temp);
    }
    check($complete && $closed, 503);
    // No Windows uma leitura transitória do sistema pode impedir a substituição.
    // Nunca remova o original para forçar a troca.
    for ($attempt = 0; $attempt < 6; ++$attempt) {
        if (@rename($temp, $path)) return;
        if (DIRECTORY_SEPARATOR === '/') break;
        usleep(1000 << $attempt);
    }
    @unlink($temp);
    reply(503);
}

// Os contadores de origem e as presenças expiram sozinhos. Em NTFS, usar um
// só descritor por consulta evita bloquear o servidor em renomeações. Nunca
// usar este caminho para nonces, filas ou reservas de pagamento.
function transientSegment(string $path, ?callable $mutate): array
{
    check(!is_link($path), 503);
    if (!$mutate && !is_file($path)) return [];
    $file=@fopen($path, $mutate ? 'c+b' : 'rb');
    check($file !== false && flock($file,$mutate ? LOCK_EX : LOCK_SH),503);
    try {
        $raw=stream_get_contents($file);
        $rows=$raw==='' ? [] : json_decode((string)$raw,true);
        check(is_array($rows),503);
        if ($mutate) {
            $before=$rows;
            $mutate($rows);
            if ($rows!==$before) {
                $data=json_encode($rows,JSON_UNESCAPED_SLASHES);
                check(is_string($data) && rewind($file) && fwrite($file,$data)===strlen($data)
                    && (strlen($data)>=strlen($raw) || ftruncate($file,strlen($data))) && fflush($file),503);
            }
        }
        return $rows;
    } finally {
        flock($file,LOCK_UN);
        fclose($file);
    }
}

function segment(string $name, ?callable $mutate = null): array
{
    check(preg_match('/^[a-z]+-[0-9a-f]{1,4}(?:-[0-9a-f]{4})?$/D', $name) === 1, 503);
    $path = storageRoot() . $name . '.json';
    if (DIRECTORY_SEPARATOR !== '/' && preg_match('/^(ip|joins|peers)-/', $name)) {
        return transientSegment($path,$mutate);
    }
    // Em POSIX, a abertura do arquivo lê uma geração completa antes ou depois da troca.
    if (!$mutate && DIRECTORY_SEPARATOR === '/') {
        check(!is_link($path),503);
        if (!is_file($path)) return [];
        $rows=json_decode((string)@file_get_contents($path),true);
        check(is_array($rows),503);
        return $rows;
    }
    check(!is_link($path . '.lock'), 503);
    if (!$mutate && !is_file($path . '.lock') && !is_file($path)) return [];
    $file = @fopen($path . '.lock', 'c+b');
    check($file !== false && flock($file, $mutate ? LOCK_EX : LOCK_SH), 503);
    try {
        clearstatcache(true, $path);
        check(!is_link($path), 503);
        $exists = is_file($path);
        $raw = $exists ? @file_get_contents($path) : '';
        check(is_string($raw), 503);
        $payout = str_starts_with($name, 'payout-');
        // A versão anterior podia criar caixas ou filas de consulta vazias.
        check(!$exists || $raw !== '' || str_starts_with($name,'box-') || str_starts_with($name,'api-'), 503);
        $rows = $raw === '' ? [] : json_decode($raw, true);
        check(is_array($rows), 503);
        if ($mutate) {
            $before = $rows;
            $mutate($rows);
            if ($rows !== $before) {
                $data = json_encode($rows, JSON_UNESCAPED_SLASHES);
                check(is_string($data), 503);
                publishSegment($path, $data, $payout || str_starts_with($name,'api-'));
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

// Faixa maior de rede (IPv4 /24, IPv6 /48). Dificulta que um único provedor ou
// bloco alugado crie muitas identidades (Sybil) trocando apenas o último octeto.
function remoteSubnet(): string
{
    $ip = inet_pton($_SERVER['REMOTE_ADDR'] ?? '');
    check($ip !== false, 403);
    return hash('sha256', 'subnet:' . (strlen($ip) === 16 ? substr($ip, 0, 6) : substr($ip, 0, 3)));
}

// Proteção de disco. Sem espaço livre mínimo, novas presenças, filas e consultas
// são recusadas antes de gravar, preservando as reservas de pagamento existentes.
function checkDisk(): void
{
    static $ok;
    if ($ok) return;
    $free = @disk_free_space(storageRoot());
    $minimum = configuredLimit('ZYPAY_MIN_FREE_MB', 64) * 1048576;
    if ($free !== false && $free < $minimum) {
        header('Retry-After: 30');
        reply(507);
    }
    $ok = true;
}

// Descarte de carga opcional (DDoS). Com ZYPAY_MAX_LOAD definido, novas entradas
// e sondagens são adiadas enquanto a carga média do servidor estiver acima do teto.
// Sessões já registradas continuam renovando presença e recebendo envelopes.
function checkLoad(): void
{
    $limit = getenv('ZYPAY_MAX_LOAD');
    if (!is_string($limit) || !is_numeric($limit) || (float)$limit <= 0 || !function_exists('sys_getloadavg')) return;
    $load = @sys_getloadavg();
    if (is_array($load) && isset($load[0]) && $load[0] > (float)$limit) {
        header('Retry-After: 15');
        reply(503);
    }
}

// Rotatividade de identidades (whitewashing). Limita IDs distintos por origem em
// uma hora, independentemente da recomposição por minuto da cota de entrada.
function checkChurn(string $group, string $id, int $now): void
{
    $limit = configuredLimit('ZYPAY_IDS_PER_HOUR', 240);
    $short = substr(hash('sha256', $id), 0, 16);
    segment('churn-' . substr($group, 0, 4), function (&$rows) use ($group, $short, $now, $limit) {
        foreach ($rows as $key => $ids) {
            $rows[$key] = array_filter($ids, fn($t) => $t > $now - 3600000);
            if (!$rows[$key]) unset($rows[$key]);
        }
        $ids = $rows[$group] ?? [];
        if (isset($ids[$short])) return;
        if (count($ids) >= $limit || (!isset($rows[$group]) && count($rows) >= 256)) throttle();
        $ids[$short] = $now;
        $rows[$group] = $ids;
    });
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
function checkSource(string $group, int $now, ?string $newId = null, ?int $capacity = null): void
{
    $join = $newId !== null;
    $name = ($join ? 'joins-' : 'ip-') . substr($group, 0, 2) . directorySuffix($group);
    segment($name, function (&$rows) use ($group, $now, $join, $newId, $capacity) {
        $rows = array_filter($rows, fn($r) => $r['at'] > $now - 120000);
        if (!isset($rows[$group]) && count($rows) >= 1024) throttle();
        $row = $rows[$group] ?? [];
        if ($join) {
            $row['known'] = array_filter($row['known'] ?? [], fn($t) => $t > $now - 60000);
            if (isset($row['known'][$newId])) return;
            consume($row, $now, $capacity ?? configuredLimit('ZYPAY_JOIN_BURST', 24), 60000);
            $row['known'][$newId] = $now;
        } else {
            consume($row, $now, configuredLimit('ZYPAY_IP_BURST', 120), 5000);
        }
        $rows[$group] = $row;
    });
}

function checkSender(string $id, string $nonce, int $time, int $now): void
{
    segment('auth-' . substr($id, 0, 2) . directorySuffix($id), function (&$rows) use ($id, $nonce, $time, $now) {
        $rows = array_filter($rows, fn($r) => $r['at'] > $now - 120000);
        if (!isset($rows[$id]) && count($rows) >= 256) throttle();
        $entry = $rows[$id] ?? [];
        $entry['used'] = array_filter($entry['used'] ?? [], fn($t) => $t > $now - 60000);
        check(!isset($entry['used'][$nonce]), 409);
        consume($entry, $now, 48, 10000);
        // Um relógio retrocedendo não deve tornar a lista ilimitada.
        check(count($entry['used']) < 640, 429);
        $entry['used'][$nonce] = $time;
        $rows[$id] = $entry;
    });
}

const PARTITIONS = 32;
const PAGE_SIZE = 128;
// Nós com 3 canais WebRTC sincronizam a cada ~30 s (P2P.md, modo silencioso).
const PRESENCE_MS = 75000;

// O valor padrão 0 mantém os nomes e o diretório de instalações existentes.
// Divisão pelos últimos bits do hash. Os primeiros continuam selecionando
// segmentos independentes dentro de cada grupo.
function directoryBits(): int
{
    static $bits;
    if ($bits === null) {
        $raw = getenv('ZYPAY_DIRECTORY_BITS');
        if ($raw === false || $raw === '') return $bits = 0;
        check(ctype_digit($raw) && (int)$raw <= 16, 503);
        $bits = (int)$raw;
    }
    return $bits;
}

function directorySuffix(string $id, int $flip = 0): string
{
    $bits = directoryBits();
    if (!$bits) return '';
    $group = (hexdec(substr($id,-4)) & ((1 << $bits) - 1)) ^ $flip;
    return sprintf('-%04x', $group);
}

function presenceSegment(string $id): string
{
    return 'peers-' . partition($id) . directorySuffix($id);
}

function partition(string $id): int
{
    return intdiv(hexdec(substr($id, 0, 2)), 256 / PARTITIONS);
}

function activeCard(string $id, int $now): ?array
{
    $entry = segment(presenceSegment($id))[$id] ?? null;
    return ($entry['seen'] ?? 0) > $now - PRESENCE_MS ? $entry['card'] : null;
}

// Malha entre bootstraps (fase 3 do plano de escala). Os clientes contam ao seu bootstrap quais
// outros bootstraps verificaram. Um endereço só é divulgado depois de relatado a partir de 3 faixas
// de rede diferentes nas últimas 24 horas. Os clientes ainda verificam cada um antes de usar.
const BOOT_PATTERN = '~^https?://[a-z0-9.\[\]:-]+/(?:[a-zA-Z0-9._-]+/)*bootstrap\.php$~D';

function reportBoots(mixed $urls, string $self, int $now): void
{
    if ($urls === null) return;
    check(is_array($urls) && count($urls) <= 4);
    $clean = [];
    foreach ($urls as $value) {
        check(is_string($value) && strlen($value) <= 512);
        if ($value !== $self && preg_match(BOOT_PATTERN, $value)) $clean[] = $value;
    }
    if (!$clean) return;
    $subnet = remoteSubnet();
    segment('boots-0', function (&$rows) use ($clean, $subnet, $now) {
        foreach ($rows as $url => $row) {
            $row = array_filter($row, fn($t) => $t > $now - 86400000);
            if ($row) $rows[$url] = $row; else unset($rows[$url]);
        }
        foreach ($clean as $url) {
            if (!isset($rows[$url]) && count($rows) >= 256) continue;
            $row = $rows[$url] ?? [];
            if (!isset($row[$subnet]) && count($row) >= 64) continue;
            $row[$subnet] = $now;
            $rows[$url] = $row;
        }
    });
}

function knownBoots(int $now): array
{
    $out = [];
    foreach (segment('boots-0') as $url => $row) {
        if (count(array_filter($row, fn($t) => $t > $now - 86400000)) >= configuredLimit('ZYPAY_BOOT_QUORUM', 3)) $out[] = $url;
    }
    shuffle($out);
    return array_slice($out, 0, 16);
}

// Índice da faixa de IDs (fase 2 do plano de escala). Os 3 bootstraps mais próximos de um ID
// guardam em qual bootstrap o nó está registrado. É só um endereço: o anúncio assinado e atual
// continua vindo do bootstrap do próprio nó.
const INDEX_MS = 900000;

function indexSegment(string $id): string
{
    return 'index-' . partition($id);
}

function indexNode(array $card, int $now, string $group): void
{
    $id = $card['id'];
    segment(indexSegment($id), function (&$rows) use ($id, $card, $now, $group) {
        $rows = array_filter($rows, fn($r) => $r['expires'] > $now);
        $old = $rows[$id] ?? null;
        if ($old && $old['at'] > $card['at']) return;
        if (!$old) {
            checkDisk();
            checkSource($group, $now, $id);
            // Cheio: sai a entrada que vence primeiro. Cada entrada custa prova de trabalho e cota de IP.
            if (count($rows) >= 2048) {
                uasort($rows, fn($a, $b) => $a['expires'] <=> $b['expires']);
                array_shift($rows);
            }
        }
        $rows[$id] = ['via' => $card['via'], 'at' => $card['at'], 'expires' => $now + INDEX_MS];
    });
}

function indexedHome(string $id, int $now): ?string
{
    $row = segment(indexSegment($id))[$id] ?? null;
    return ($row['expires'] ?? 0) > $now ? $row['via'] : null;
}

function registerNode(array $card, string $session, int $now, string $group): void
{
    $id = $card['id'];
    segment(presenceSegment($id), function (&$peers) use ($id, $card, $session, $now, $group) {
        $peers = array_filter($peers, fn($p) => $p['seen'] > $now - PRESENCE_MS);
        check(isset($peers[$id]) || count($peers) < 256, 503);
        $old = $peers[$id] ?? null;
        if (!$old) {
            // Nova presença: carga, disco, cota do IP, cota da faixa de rede e rotatividade.
            checkLoad();
            checkDisk();
            checkSource($group, $now, $id);
            checkSource(remoteSubnet(), $now, $id, configuredLimit('ZYPAY_SUBNET_JOIN_BURST', 96));
            checkChurn($group, $id, $now);
        }
        if ($old && ($old['seen'] > $now || $old['card']['at'] > $card['at'])) return;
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
        $peers = segment('peers-' . $i . directorySuffix($self));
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

// Janela do anel. Começa no segmento do próprio ID e lê nas duas direções
// até encontrar 8 vizinhos de cada lado. Não depende de um índice global.
function directoryWindow(string $self, int $now): array
{
    $suffix = directorySuffix($self);
    $home = partition($self);
    $cache = [];
    $load = static function (int $i) use (&$cache, $suffix, $self, $now): array {
        if (!isset($cache[$i])) {
            $rows = segment('peers-' . $i . $suffix);
            unset($rows[$self]);
            $rows = array_filter($rows, fn($p) => $p['seen'] > $now - PRESENCE_MS);
            ksort($rows, SORT_STRING);
            $cache[$i] = $rows;
        }
        return $cache[$i];
    };
    $near = [];
    foreach ([1,-1] as $step) {
        $left = 8;
        for ($offset=0; $offset<=PARTITIONS; ++$offset) {
            $rows = $load(($home + $offset*$step + PARTITIONS) % PARTITIONS);
            if ($step < 0) $rows = array_reverse($rows, true);
            foreach ($rows as $id=>$row) {
                $relative = strcmp($id,$self)*$step;
                if (($offset===0 && $relative<=0) || ($offset===PARTITIONS && $relative>=0)) continue;
                $near[$id]=$row['card'];
                if (--$left===0) break 2;
            }
        }
    }
    ksort($near,SORT_STRING);
    $page=['ids'=>array_keys($near),'peers'=>array_values($near),'next'=>null,'compact'=>count($near)===16];
    // A posição da ponte depende dos menores IDs do grupo inteiro, nunca
    // da posição do participante na janela circular.
    if ($bits=directoryBits()) {
        $first=[];
        for ($i=0;$i<=$home;++$i) {
            foreach ($load($i) as $id=>$_) {
                if (strcmp($id,$self)>0) break 2;
                $first[]=$id;
                if (count($first)===$bits) break 2;
            }
        }
        $page['bridge']=directoryBridge($self,$first,$now);
    }
    return $page;
}

// Cada um dos primeiros B participantes liga-se ao de mesma posição no
// grupo que difere pelo bit dessa posição. Uma única ponte extra por nó.
function directoryBridge(string $id, array $ids, int $now): ?array
{
    $bits = directoryBits();
    if (!$bits) return null;
    $rank = 0;
    foreach ($ids as $other) {
        if (strcmp($other,$id) >= 0) break;
        if (++$rank >= $bits) return null;
    }
    $suffix = directorySuffix($id,1 << $rank);
    for ($i = 0; $i < PARTITIONS; ++$i) {
        $rows = segment('peers-' . $i . $suffix);
        ksort($rows,SORT_STRING);
        foreach ($rows as $row) {
            if ($row['seen'] <= $now - PRESENCE_MS) continue;
            if ($rank-- === 0) return $row['card'];
        }
    }
    return null;
}

// Cada caixa é isolada por destino. Só se grava quando há movimento ou expiração.
function mailbox(string $to, callable $fn, bool $write = false): void
{
    $now = (int) floor(microtime(true) * 1000);
    $name = 'box-' . substr($to, 0, 3) . directorySuffix($to);
    if (!$write && !is_file(storageRoot() . $name . '.json')) {
        $empty = ['signals' => [], 'messages' => []];
        $fn($empty);
        return;
    }
    if ($write) checkDisk();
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
