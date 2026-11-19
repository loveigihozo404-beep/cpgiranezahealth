<?php
declare(strict_types=1);

putenv('CPGH_ENV=test');
putenv('CPGH_DB_NAME=cpgh_auth_unit_test');
putenv('CPGH_EMAIL_OUTBOX_KEY=' . base64_encode(str_repeat('t', 32)));
require_once __DIR__ . '/../config.php';
require_once __DIR__ . '/../security.php';

function expect(bool $condition, string $message): void
{
    if (!$condition) {
        fwrite(STDERR, "FAIL: {$message}\n");
        exit(1);
    }

    echo "PASS: {$message}\n";
}

$code = '583104';
$encrypted = apiEncryptEmailCode($code);
$encryptedJob = [
    'code_ciphertext' => $encrypted['ciphertext'],
    'code_nonce' => $encrypted['nonce'],
    'code_tag' => $encrypted['tag'],
];
expect(strlen($encrypted['ciphertext']) === 6, 'verification code is encrypted into a bounded payload');
expect(apiDecryptEmailCode($encryptedJob) === $code, 'encrypted verification code round-trips');

$tamperedJob = $encryptedJob;
$tamperedJob['code_tag'] = str_repeat("\0", 16);
try {
    apiDecryptEmailCode($tamperedJob);
    expect(false, 'tampered verification payload is rejected');
} catch (RuntimeException) {
    expect(true, 'tampered verification payload is rejected');
}

putenv('CPGH_EMAIL_OUTBOX_KEY=' . base64_encode(str_repeat('x', 32)));
try {
    apiDecryptEmailCode($encryptedJob);
    expect(false, 'wrong outbox key is rejected');
} catch (RuntimeException) {
    expect(true, 'wrong outbox key is rejected');
}

expect(apiEmailOutboxRetryDelay(1) === 30, 'first retry delay is bounded');
expect(apiEmailOutboxRetryDelay(5) === 480, 'retry delay increases exponentially');
expect(apiEmailOutboxRetryDelay(100) === 3600, 'retry delay has a one-hour cap');

putenv('CPGH_EMAIL_OUTBOX_KEY=' . base64_encode(str_repeat('t', 32)));
$_SERVER['HTTP_IDEMPOTENCY_KEY'] = str_repeat('a', 64);
expect(
    apiEmailRequestIdempotencyHash() === hash('sha256', str_repeat('a', 64)),
    'idempotency keys are stored only as a SHA-256 digest',
);

$generated = apiGenerateEmailCode();
expect(
    preg_match('/^\d{6}$/', $generated['code']) === 1 && password_verify($generated['code'], $generated['hash']),
    'verification codes are six digits and stored as password hashes',
);

echo "All auth outbox unit checks passed.\n";
