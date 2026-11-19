<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/config.php';
require_once __DIR__ . '/security.php';

if ((getenv('CPGH_EMAIL_WORKER_ENABLED') ?: '') !== '1') {
    fwrite(STDERR, "Email worker is disabled. Set CPGH_EMAIL_WORKER_ENABLED=1 to run it.\n");
    exit(1);
}
if (apiEmailOutboxConfigurationError() !== null) {
    fwrite(STDERR, "Email worker configuration is incomplete. Check CPGH_EMAIL_OUTBOX_KEY.\n");
    exit(1);
}
if (apiMailConfigurationError() !== null) {
    fwrite(STDERR, "Email worker configuration is incomplete. Check the SMTP environment.\n");
    exit(1);
}

$once = in_array('--once', $argv, true);
$pollSeconds = 5;
foreach ($argv as $argument) {
    if (preg_match('/^--poll-seconds=(\d+)$/', $argument, $matches)) {
        $pollSeconds = max(1, min(60, (int) $matches[1]));
    }
}

try {
    $pdo = appDatabase();
    do {
        $processed = apiProcessEmailOutbox($pdo);
        if ($once) {
            break;
        }
        if (!$processed) {
            sleep($pollSeconds);
        }
    } while (true);
} catch (Throwable $error) {
    fwrite(STDERR, "Email worker stopped because a queue operation failed. Check the server log.\n");
    error_log('[carepath-api] Email worker stopped after a queue error.');
    exit(1);
}
