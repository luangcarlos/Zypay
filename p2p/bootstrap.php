<?php
declare(strict_types=1);

// Rendez-vous PHP. Presença, envelopes cifrados e verificação assinada do Asaas.
require_once __DIR__ . '/http.php';

// Web Crypto transmite r || s, OpenSSL verifica em DER.
function verifySignature(OpenSSLAsymmetricKey $key, string $text, mixed $sig): void
{
    $raw = binary($sig, 64);
    $parts = '';
    foreach (str_split($raw, 32) as $number) {
        $number = ltrim($number, "\0");
        if ($number === '' || ord($number[0]) >= 128) $number = "\0" . $number;
        $parts .= "\x02" . chr(strlen($number)) . $number;
    }
    check(openssl_verify($text, "\x30" . chr(strlen($parts)) . $parts, $key, OPENSSL_ALGO_SHA256) === 1, 401);
}

function publicKey(mixed $encoded): OpenSSLAsymmetricKey
{
    $raw = binary($encoded, 91);
    // Cabeçalho SPKI id-ecPublicKey / prime256v1, ponto não comprimido.
    check(str_starts_with(bin2hex($raw), '3059301306072a8648ce3d020106082a8648ce3d03010703420004'));
    $key = @openssl_pkey_get_public("-----BEGIN PUBLIC KEY-----\n" . chunk_split($encoded, 64, "\n") . "-----END PUBLIC KEY-----\n");
    check($key !== false);
    return $key;
}

[$envelope,$now,$url,$group] = readEnvelope();
if (($envelope['zyApi']??null)===1) {
    require_once __DIR__ . '/api.php';
    apiCall($envelope,$now);
}
if (is_string($envelope['probe'] ?? null) && preg_match('/^[a-f0-9-]{36}$/D', $envelope['probe'])) {
    checkLoad();
    if (isset($envelope['challenge'])) {
        check(is_string($envelope['challenge']) && preg_match('/^[a-f0-9]{64}$/D', $envelope['challenge']));
        $manifest = @file_get_contents(__DIR__ . '/release.json', false, null, 0, 65536);
        $files = json_decode($manifest ?: '{}', true)['files'] ?? [];
        foreach (['bootstrap.php', 'files.php','http.php','api.php'] as $file) {
            check(($files['p2p/' . $file] ?? '') === hash_file('sha256', __DIR__ . '/' . $file), 503);
        }
        reply(200, ['service' => 'zypay2-p2p-v2', 'probe' => $envelope['probe'], 'endpoint' => $url,
            'challenge' => $envelope['challenge'], 'release' => hash('sha256', $manifest),
            'commission' => '0x2994468a60f4843986bc0c7C604d2478aD7bDB46']);
    }
    reply(200, ['service' => 'zypay2-p2p-v2', 'probe' => $envelope['probe'], 'endpoint' => $url,
        'asaas' => function_exists('curl_init')]);
}
$payload = $envelope['payload'] ?? null;
check(is_string($payload));
$decoded = base64_decode($payload, true);
check(is_string($decoded));
$req = filterInput(json_decode($decoded, true, 10));
check(($req['v'] ?? null) === 1 && ($req['endpoint'] ?? null) === $url);
check(is_int($req['time'] ?? null) && abs($req['time'] - $now) < 60000, 401);
foreach (['nonce', 'session'] as $field) {
    check(is_string($req[$field] ?? null) && preg_match('/^[a-f0-9-]{36}$/D', $req[$field]));
}
$action = $req['action'] ?? '';
check(in_array($action, ['sync', 'signal', 'relay', 'leave', 'directory', 'publish', 'asaas-status', 'asaas-pix'], true));
$card = $req['card'] ?? null;
$id = $card['id'] ?? null;
check(is_array($card) && count($card) === 7 && validId($id));
// Prova de trabalho v2 (24 bits). A v1 (12 bits) é aceita durante a transição, a menos
// que o operador defina ZYPAY_STRONG_WORK=1 depois que os clientes atualizarem.
check(is_int($card['work'] ?? null) && $card['work'] >= 0 && $card['work'] <= 4294967295, 401);
$strongWork = str_starts_with(hash('sha256', 'zy2-work-v2:' . $id . ':' . $card['work']), '000000');
check($strongWork || (getenv('ZYPAY_STRONG_WORK') !== '1'
    && str_starts_with(hash('sha256', 'zy2-work-v1:' . $id . ':' . $card['work']), '000')), 401);
$key = publicKey($card['key'] ?? null);
check(hash('sha256', base64_decode($card['key'])) === $id, 401);
verifySignature($key, 'zy2-request:' . $payload, $envelope['signature'] ?? null);
publicKey($card['dh'] ?? null);
check(is_int($card['at'] ?? null) && abs($now - $card['at']) < 90000, 401);
check(is_string($card['via'] ?? null) && strlen($card['via']) <= 512);
check($action !== 'sync' || $card['via'] === $url);
verifySignature($key, json_encode(['zy2-card', $id, $card['key'], $card['dh'], $card['at'], $card['via'], $card['work']],
    JSON_UNESCAPED_SLASHES), $card['proof'] ?? null);

if ($action === 'signal' || $action === 'relay') {
    $packet = $req['packet'] ?? null;
    $to = $packet['to'] ?? null;
    check(is_array($packet) && count($packet) === 5 && validId($to) && $to !== $id && ($packet['from'] ?? '') === $id);
    check(is_int($packet['at'] ?? null) && abs($now - $packet['at']) < 45000);
    binary($packet['iv'] ?? null, 12);
    $limit = $action === 'signal' ? 32000 : 12288;
    check(is_string($packet['data'] ?? null) && strlen($packet['data']) <= $limit);
    $cipher = base64_decode($packet['data'], true);
    check(is_string($cipher) && strlen($cipher) >= 16 && base64_encode($cipher) === $packet['data']);
}

// A confirmação de retirada da fila só pode ser feita pelo destinatário autenticado.
// Ela é independente do recibo cifrado que volta ao remetente.
function collect(array &$queue, string $id, mixed $acks, int $limit): array
{
    check(is_array($acks) && count($acks) <= $limit);
    $items = [];
    foreach ($queue as $keyId => $item) {
        if ($item['packet']['to'] !== $id) continue;
        if (in_array($keyId, $acks, true)) unset($queue[$keyId]);
        else $items[] = ['token' => $keyId, 'card' => $item['card'], 'packet' => $item['packet']];
    }
    return $items;
}

checkSender($id, $req['nonce'], $req['time'], $now);
$result = ['nonce' => $req['nonce'], 'serverTime' => $now];
if ($action === 'asaas-status' || $action === 'asaas-pix') {
    // Em réplicas privadas, o operador pode limitar o encaminhamento aos IDs autorizados.
    $permitted = trim((string)getenv('ZYPAY_ASAAS_NODES'));
    if ($permitted !== '') check(in_array($id, array_map('trim', explode(',', $permitted)), true), 403);
    // O servidor de confiança pode ser diferente do servidor da conexão P2P.
    // A assinatura do nó, prova de trabalho, limites e nonce já foram verificados acima.
    check($card['via'] === $url, 409);
    $token = $req['token'] ?? null;
    check(is_string($token) && preg_match('/^[!-~]{1,4096}$/D', $token) === 1);
    // Nunca inserir a credencial em filas, logs ou anúncios do nó.
    $finish = static function (int $status) use ($result): never {
        reply($status, $result + ['service' => 'asaas']);
    };
    if (!function_exists('curl_init')) $finish(503);

    $path = 'myAccount/status/';
    $body = null;
    if ($action === 'asaas-pix') {
        $params = $req['pix'] ?? null;
        check(is_array($params));
        $op = $params['op'] ?? null;
        $ref = $params['ref'] ?? '';
        $code = $params['code'] ?? '';
        $amount = $params['cents'] ?? 0;
        if (in_array($op, ['charge', 'payment', 'create'], true)) {
            check(is_string($ref) && preg_match('/^[a-zA-Z0-9_@.+-]{1,128}$/D', $ref));
        }
        if (in_array($op, ['pay', 'create'], true)) {
            check(is_int($amount) && $amount > 0 && $amount <= 9999999999);
        }
        if (in_array($op, ['pay', 'decode'], true)) {
            check(is_string($code) && preg_match('/^000201[ -~]{20,1010}6304[0-9A-F]{4}$/D', $code));
        }
        // Sem URL, cabeçalhos ou corpo arbitrários e sem reenvio de pagamentos.
        switch ($op) {
            case 'balance': $path = 'finance/balance'; break;
            case 'keys': $path = 'pix/addressKeys?status=ACTIVE'; break;
            case 'charge': $path = 'payments?pixQrCodeId=' . rawurlencode($ref); break;
            case 'payment':
                check(preg_match('/^[a-zA-Z0-9_-]+$/D', $ref));
                $path = 'pix/transactions/' . $ref;
                break;
            case 'create':
                $path = 'pix/qrCodes/static';
                $body = ['addressKey' => $ref, 'value' => $amount / 100, 'format' => 'PAYLOAD',
                    'allowsMultiplePayments' => false, 'expirationSeconds' => 900];
                break;
            case 'decode':
                $path = 'pix/qrCodes/decode';
                $body = ['payload' => $code];
                break;
            case 'pay':
                $maxPix = getenv('ZYPAY_ASAAS_MAX_CENTS');
                if ($maxPix !== false && $maxPix !== '') check(ctype_digit($maxPix) && $amount <= (int)$maxPix, 403);
                check(is_string($params['order'] ?? null) && preg_match('/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/D', $params['order']));
                $operation = hash('sha256', $id . '/' . $params['order']);
                segment('payout-' . substr($operation, 0, 2), function (&$rows) use ($operation, $now) {
                    $rows = array_filter($rows, fn($date) => $date > $now - 7 * 86400000);
                    check(!isset($rows[$operation]), 409);
                    check(count($rows) < 4096, 503);
                    $rows[$operation] = $now;
                });
                $path = 'pix/qrCodes/pay';
                $body = ['qrCode' => ['payload' => $code], 'value' => $amount / 100];
                break;
            default: $finish(400);
        }
    }
    $ch = curl_init('https://api.asaas.com/v3/' . $path);
    $response = '';
    curl_setopt_array($ch, [
        CURLOPT_HTTPHEADER => ['Accept: application/json', 'Content-Type: application/json', 'access_token: ' . $token],
        CURLOPT_USERAGENT => 'Zypay/1.0',
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_WRITEFUNCTION => static function ($curl, string $chunk) use (&$response): int {
            if (strlen($response) + strlen($chunk) > 65536) return 0;
            $response .= $chunk;
            return strlen($chunk);
        },
        CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_CONNECTTIMEOUT => 5,
        CURLOPT_TIMEOUT => 10,
        CURLOPT_MAXFILESIZE => 65536
    ]);
    if ($body !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
    $ok = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    if ($ok === false) $finish(curl_errno($ch) === CURLE_OPERATION_TIMEDOUT ? 504 : 502);
    if (in_array($status, [400, 401, 403, 429], true)) $finish($status);
    if (!in_array($status, [200, 201], true)) $finish(502);
    $data = json_decode($response, true);
    if ($action === 'asaas-pix') {
        if (!is_array($data)) $finish(502);
        $filtered = array_intersect_key($data, array_flip(['id', 'status', 'balance', 'payload', 'value',
            'originalValue', 'finalValue', 'endToEndIdentifier', 'endToEndId', 'expirationDate']));
        // Recebedor do código (nome e banco) para o pagador conferir antes de travar o USDC.
        if ($op === 'decode' && is_array($data['receiver'] ?? null)) {
            $filtered['receiver'] = array_map(static fn($v) => preg_replace('/^(.{0,80}).*$/us', '$1', preg_replace('/[^\P{C}]|[<>]/u', '', $v) ?? ''),
                array_filter(array_intersect_key($data['receiver'], array_flip(['name', 'tradingName', 'ispbName'])), 'is_string'));
        }
        if ($op === 'charge' || $op === 'keys') {
            $fields = $op === 'keys' ? ['key', 'status'] : ['id', 'pixQrCodeId', 'billingType', 'status', 'value'];
            $filtered['data'] = array_map(static fn($item) => array_intersect_key($item, array_flip($fields)), $data['data'] ?? []);
        }
        reply(200, $result + ['service' => 'asaas', 'pix' => $filtered]);
    }
    $finish(is_string($data['general'] ?? null) && $data['general'] !== '' ? 200 : 502);
}
if ($action === 'leave') {
    segment(presenceSegment($id), function (&$peers) use ($id, $req) {
        if (($peers[$id]['session'] ?? '') === $req['session']) unset($peers[$id]);
    });
} elseif ($action === 'signal' || $action === 'relay') {
    check(activeCard($to, $now) !== null, 404);
    $relay = $action === 'relay';
    mailbox($to, function (&$box) use ($id, $to, $relay, $packet, $card, $now) {
        $queue = &$box[$relay ? 'messages' : 'signals'];
        $slot = hash('sha256', $id . $to . $packet['iv']);
        if (isset($queue[$slot])) return;
        check(count($queue) < ($relay ? 16 : 24), 429);
        // Um único remetente não ocupa toda a caixa do destinatário (DoS de sinalização).
        // Sobram vagas para outros nós mesmo durante uma inundação.
        $mine = 0;
        foreach ($queue as $item) if (($item['packet']['from'] ?? '') === $id) ++$mine;
        check($mine < ($relay ? 12 : 16), 429);
        $expires = min($now + 30000, $packet['at'] + 45000);
        $queue[$slot] = ['packet' => $packet, 'card' => $card, 'expires' => $expires];
    }, true);
    if ($relay) $result['queued'] = true;
} else {
    if ($action === 'publish') {
        // O nó publica no índice da sua faixa em qual bootstrap está. O endereço é assinado no anúncio.
        check(preg_match('#^https?://[^\s]+/p2p/bootstrap\.php$#D', $card['via']) === 1);
        indexNode($card, $now, $group);
        reply(200, $result + ['indexed' => true]);
    }
    if ($action === 'directory' && isset($req['find'])) {
        check(validId($req['find']) && $req['find'] !== $id);
        $found = activeCard($req['find'], $now);
        reply(200, $result + ['found' => $found] + ($found ? [] : ['home' => indexedHome($req['find'], $now)]));
    }
    $after = $req['after'] ?? '';
    $since = $req['since'] ?? 0;
    check(($after === '' || validId($after)) && is_int($since) && $since >= 0);
    if ($action === 'sync') {
        registerNode($card, $req['session'], $now, $group);
        reportBoots($req['boots'] ?? null, $url, $now);
        if (($req['wantBoots'] ?? false) === true) $result['federation'] = knownBoots($now);
        // Vizinhos públicos do operador. Nunca usar um endereço recebido do
        // cliente aqui, nem fazer requisições PHP para essas URLs.
        $neighbors = trim((string)getenv('ZYPAY_BOOTSTRAPS'));
        if ($neighbors !== '') {
            $result['neighbors'] = [];
            foreach (array_slice(explode(',', $neighbors),0,8) as $value) {
                $candidate = trim($value);
                if (strlen($candidate) <= 512 && $candidate !== $url &&
                    preg_match('~^https?://[a-z0-9.\[\]:-]+/(?:[a-zA-Z0-9._-]+/)*bootstrap\.php$~D',$candidate)) {
                    $result['neighbors'][] = $candidate;
                }
            }
        }
        mailbox($id, function (&$box) use (&$result, $id, $req) {
            $result['signals'] = collect($box['signals'], $id, $req['acks'] ?? [], 24);
            $result['messages'] = collect($box['messages'], $id, $req['messageAcks'] ?? [], 16);
        });
        if (($req['inboxOnly'] ?? false) === true) reply(200, $result + ['inboxOnly' => true]);
        if ($after === '' && ($req['window'] ?? false) === true &&
            (directoryBits() || getenv('ZYPAY_DIRECTORY_WINDOW') === '1')) {
            reply(200, $result + directoryWindow($id,$now));
        }
    }
    $result += directoryPage($id, $after, $since, $now);
    if ($action === 'sync' && $after === '' && directoryBits()) {
        $result['bridge'] = directoryBridge($id, $result['ids'], $now);
    }
}
reply(200, $result);
