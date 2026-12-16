<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/p2p/http.php';
require_once dirname(__DIR__) . '/p2p/api.php';

[$envelope,$now] = readEnvelope();
check(($envelope['zyApi'] ?? null) === 1);
apiCall($envelope,$now);
