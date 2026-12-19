<?php if (!isset($page) || !function_exists('e')) { http_response_code(404); exit; } ?>
<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#4f0ec6">
  <title><?= e($page['code']) ?> · <?= e($page['title']) ?> · Zypay</title>
  <link rel="icon" href="<?= e($page['base']) ?>pwa/icon-192.png">
  <link rel="stylesheet" href="<?= e($page['base']) ?>assets/css/erro.css">
</head>
<body>
  <main class="erro">
    <img class="erro-logo erro-claro" src="<?= e($page['base']) ?>assets/img/logo-claro.png" alt="Zypay">
    <img class="erro-logo erro-escuro" src="<?= e($page['base']) ?>assets/img/logo-escuro.png" alt="Zypay">
    <p class="erro-codigo">Erro <?= e($page['code']) ?></p>
    <h1><?= e($page['title']) ?></h1>
    <p><?= e($page['text']) ?></p>
    <a class="erro-botao" href="<?= e($page['base']) ?>">Voltar ao Zypay</a>
  </main>
</body>
</html>
