<?php
declare(strict_types=1);

function apiAccountAllowed(array $user): bool
{
    return !$user['is_archived'] && $user['email_verified']
        && in_array(strtoupper($user['request_status']), ['ACTIVE', 'APPROVED'], true)
        && in_array($user['role'], ['ADMIN', 'STUDENT'], true);
}

function apiCheckAccount(array $user): void
{
    if ($user['is_archived']) apiFail('This account is archived. Contact the admissions office.', 403, 'ACCOUNT_ARCHIVED');
    if (!$user['email_verified']) apiFail('Verify your email address before signing in.', 403, 'EMAIL_NOT_CONFIRMED');
    if (!apiAccountAllowed($user)) apiFail('Your account is awaiting approval or is restricted.', 403, 'ACCOUNT_RESTRICTED');
}

function apiVerifyPassword(string $password, string $hash): bool
{
    if (str_starts_with($hash, '$2b$')) {
        $hash = '$2y$' . substr($hash, 4);
    }

    return password_verify($password, $hash);
}

function apiRateLimit(PDO $pdo, string $action, int $maximum = 5, int $seconds = 900): void
{
    $key = hash('sha256', $action . '|' . ($_SERVER['REMOTE_ADDR'] ?? 'cli'));
    $pdo->beginTransaction();
    $pdo->prepare('INSERT IGNORE INTO api_action_limits(identity_hash,window_start,attempts) VALUES (?,UTC_TIMESTAMP(),0)')->execute([$key]);
    $q = $pdo->prepare('SELECT *, UNIX_TIMESTAMP(UTC_TIMESTAMP()) - UNIX_TIMESTAMP(window_start) AS age FROM api_action_limits WHERE identity_hash=? FOR UPDATE');
    $q->execute([$key]); $row = $q->fetch();
    if ((int)$row['age'] >= $seconds) {
        $pdo->prepare('UPDATE api_action_limits SET window_start=UTC_TIMESTAMP(),attempts=0 WHERE identity_hash=?')->execute([$key]);
        $row['attempts'] = 0;
    }
    if ((int)$row['attempts'] >= $maximum) { $pdo->rollBack(); apiFail('Too many requests. Try again later.',429,'RATE_LIMITED'); }
    $pdo->prepare('UPDATE api_action_limits SET attempts=attempts+1 WHERE identity_hash=?')->execute([$key]);
    $pdo->commit();
}

function apiMailConfigurationError(): ?string
{
    $config = appConfig();
    $missing = [];
    if ($config['smtp_host'] === '') {
        $missing[] = 'CPGH_SMTP_HOST';
    } elseif (preg_match('/[\r\n\/\s]/', $config['smtp_host'])) {
        return 'CPGH_SMTP_HOST must be a hostname or IP address.';
    }
    if ($config['smtp_port'] < 1 || $config['smtp_port'] > 65535) {
        return 'CPGH_SMTP_PORT must be between 1 and 65535.';
    }
    if (!is_int($config['smtp_timeout_seconds']) || $config['smtp_timeout_seconds'] < 1 || $config['smtp_timeout_seconds'] > 60) {
        return 'CPGH_SMTP_TIMEOUT_SECONDS must be an integer between 1 and 60.';
    }
    if (!filter_var($config['mail_from'], FILTER_VALIDATE_EMAIL) || preg_match('/[\r\n]/', $config['mail_from'])) {
        $missing[] = 'CPGH_MAIL_FROM (a valid sender address)';
    }

    $localTestServer = $config['environment'] === 'test'
        && in_array(strtolower($config['smtp_host']), ['127.0.0.1', 'localhost', '::1', '[::1]'], true);
    $tlsModes = $localTestServer ? ['starttls', 'tls', 'none'] : ['starttls', 'tls'];
    if (!in_array($config['smtp_tls'], $tlsModes, true)) {
        $missing[] = 'CPGH_SMTP_TLS (starttls or tls)';
    }

    $hasUser = $config['smtp_user'] !== '';
    $hasPassword = $config['smtp_password'] !== '';
    if ($hasUser !== $hasPassword) {
        $missing[] = 'both CPGH_SMTP_USER and CPGH_SMTP_PASSWORD';
    } elseif (!$localTestServer && !$hasUser) {
        $missing[] = 'CPGH_SMTP_USER and CPGH_SMTP_PASSWORD';
    }

    if ($missing !== []) {
        return 'Configure ' . implode(', ', $missing) . ' in the API server environment.';
    }

    return null;
}

function apiMailReady(): bool
{
    return apiMailConfigurationError() === null;
}

function apiEmailOutboxKey(): string
{
    $encodedKey = trim((string) appConfig()['email_outbox_key']);
    $key = base64_decode($encodedKey, true);
    if (!is_string($key) || strlen($key) !== 32) {
        throw new RuntimeException('CPGH_EMAIL_OUTBOX_KEY must be a base64-encoded 32-byte key.');
    }

    return $key;
}

function apiEmailOutboxConfigurationError(): ?string
{
    try {
        apiEmailOutboxKey();
    } catch (RuntimeException) {
        return 'Configure CPGH_EMAIL_OUTBOX_KEY as a base64-encoded 32-byte key.';
    }

    return null;
}

function apiEncryptEmailCode(string $code): array
{
    if (!preg_match('/^\d{6}$/', $code)) {
        throw new RuntimeException('The email verification request is invalid.');
    }

    $nonce = random_bytes(12);
    $tag = '';
    $ciphertext = openssl_encrypt(
        $code,
        'aes-256-gcm',
        apiEmailOutboxKey(),
        OPENSSL_RAW_DATA,
        $nonce,
        $tag,
        'cpgh-email-outbox-v1',
        16,
    );
    if (!is_string($ciphertext) || strlen($tag) !== 16) {
        throw new RuntimeException('The email outbox payload could not be encrypted.');
    }

    return ['ciphertext' => $ciphertext, 'nonce' => $nonce, 'tag' => $tag];
}

function apiDecryptEmailCode(array $job): string
{
    $code = openssl_decrypt(
        (string) $job['code_ciphertext'],
        'aes-256-gcm',
        apiEmailOutboxKey(),
        OPENSSL_RAW_DATA,
        (string) $job['code_nonce'],
        (string) $job['code_tag'],
        'cpgh-email-outbox-v1',
    );
    if (!is_string($code) || !preg_match('/^\d{6}$/', $code)) {
        throw new RuntimeException('The email outbox payload could not be decrypted.');
    }

    return $code;
}

function apiEmailRequestIdempotencyHash(): string
{
    $key = trim((string) ($_SERVER['HTTP_IDEMPOTENCY_KEY'] ?? ''));
    if ($key === '') {
        $key = bin2hex(random_bytes(32));
    } elseif (!preg_match('/^[A-Za-z0-9._:-]{16,128}$/', $key)) {
        apiFail('The idempotency key is invalid.', 400, 'INVALID_IDEMPOTENCY_KEY');
    }

    return hash('sha256', $key);
}

function apiFindEmailRequest(PDO $pdo, string $idempotencyHash): ?array
{
    $query = $pdo->prepare('SELECT e.purpose,e.status,h.email FROM api_email_requests r
        JOIN api_email_outbox e ON e.id=r.outbox_id
        JOIN health h ON h.id=e.user_id
        WHERE r.idempotency_key=? LIMIT 1');
    $query->execute([$idempotencyHash]);
    $request = $query->fetch();

    return $request ?: null;
}

function apiReplayEmailRequest(PDO $pdo, string $idempotencyHash, string $email, string $purpose): bool
{
    $request = apiFindEmailRequest($pdo, $idempotencyHash);
    if (!$request) {
        return false;
    }
    if (strtolower((string) $request['email']) !== $email || $request['purpose'] !== $purpose) {
        apiFail('The idempotency key was already used for a different request.', 409, 'IDEMPOTENCY_KEY_REUSED');
    }
    if ($request['status'] === 'failed') {
        apiFail('Email delivery failed after the allowed retries. Request a new code or contact support.', 503, 'EMAIL_DELIVERY_FAILED');
    }
    if ($request['status'] === 'cancelled') {
        apiFail('This email request was superseded. Request a new code.', 409, 'EMAIL_REQUEST_SUPERSEDED');
    }

    apiReply([
        'ok' => true,
        'status' => $request['status'],
        'message' => 'The email request is already queued or has been processed.',
    ], 202);
}

function apiQueueEmailOutbox(PDO $pdo, int $userId, string $purpose, string $idempotencyHash): array
{
    $account = $pdo->prepare('SELECT id FROM health WHERE id=? FOR UPDATE');
    $account->execute([$userId]);
    if (!$account->fetch()) {
        throw new RuntimeException('The account for this email request is unavailable.');
    }

    $active = $pdo->prepare("SELECT id,status FROM api_email_outbox
        WHERE user_id=? AND purpose=? AND (
            status='queued' OR (status='processing' AND locked_until>UTC_TIMESTAMP())
        )
        ORDER BY id DESC LIMIT 1 FOR UPDATE");
    $active->execute([$userId, $purpose]);
    $job = $active->fetch();
    if ($job) {
        $pdo->prepare('INSERT INTO api_email_requests(idempotency_key,outbox_id) VALUES (?,?)')
            ->execute([$idempotencyHash, $job['id']]);
        return ['id' => (int) $job['id'], 'status' => (string) $job['status']];
    }

    $pdo->prepare("UPDATE api_email_outbox SET status='cancelled',locked_until=NULL,lease_token=NULL
        WHERE user_id=? AND purpose=? AND status='processing' AND (locked_until IS NULL OR locked_until<=UTC_TIMESTAMP())")
        ->execute([$userId, $purpose]);

    $delivery = apiGenerateEmailCode();
    $encrypted = apiEncryptEmailCode($delivery['code']);
    apiStoreEmailToken($pdo, $userId, $purpose, $delivery['hash']);
    $insert = $pdo->prepare("INSERT INTO api_email_outbox
        (user_id,purpose,token_hash,code_ciphertext,code_nonce,code_tag,status,available_at)
        VALUES (?,?,?,?,?,?,'queued',UTC_TIMESTAMP())");
    $insert->execute([
        $userId,
        $purpose,
        $delivery['hash'],
        $encrypted['ciphertext'],
        $encrypted['nonce'],
        $encrypted['tag'],
    ]);
    $outboxId = (int) $pdo->lastInsertId();
    $pdo->prepare('INSERT INTO api_email_requests(idempotency_key,outbox_id) VALUES (?,?)')
        ->execute([$idempotencyHash, $outboxId]);

    return ['id' => $outboxId, 'status' => 'queued'];
}

function apiEmailOutboxRetryDelay(int $attempt): int
{
    return min(3600, 30 * (2 ** max(0, $attempt - 1)));
}

function apiEmailDeliveryFailureCode(Throwable $error): string
{
    $message = $error->getMessage();
    if (preg_match('/^SMTP ([a-z ]+) was rejected \(response (\d{3})\)\.?$/i', $message, $matches)) {
        $phase = strtolower(str_replace(' ', '_', trim($matches[1])));
        return 'smtp_' . $phase . '_' . $matches[2];
    }
    if (preg_match('/^SMTP connection failed \(network error (\d+)\)\.?$/i', $message, $matches)) {
        return 'smtp_network_' . $matches[1];
    }
    if (stripos($message, 'SMTP delivery timed out') !== false) {
        return 'smtp_timeout';
    }
    if (stripos($message, 'SMTP TLS negotiation failed') !== false) {
        return 'smtp_tls_failed';
    }

    return 'delivery_failed';
}

/** SMTP with verified TLS; credentials and message bodies are never logged. */
function apiSendCode(string $email, string $code, string $purpose): void
{
    $config = appConfig();
    $configurationError = apiMailConfigurationError();
    if ($configurationError !== null) {
        throw new RuntimeException($configurationError);
    }
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || preg_match('/[\r\n]/', $email)) {
        throw new RuntimeException('The recipient email address is invalid.');
    }
    if (!in_array($purpose, ['verify', 'reset'], true) || !preg_match('/^\d{6}$/', $code)) {
        throw new RuntimeException('The email verification request is invalid.');
    }

    $host = $config['smtp_host'];
    $addressHost = str_contains($host, ':') && !str_starts_with($host, '[') ? '[' . $host . ']' : $host;
    $scheme = $config['smtp_tls'] === 'tls' ? 'tls://' : 'tcp://';
    $target = $scheme . $addressHost . ':' . $config['smtp_port'];
    $deadline = hrtime(true) + $config['smtp_timeout_seconds'] * 1_000_000_000;
    $remainingSeconds = static function () use ($deadline): float {
        $remaining = $deadline - hrtime(true);
        if ($remaining <= 0) {
            throw new RuntimeException('SMTP delivery timed out.');
        }

        return $remaining / 1_000_000_000;
    };
    $setStreamTimeout = static function ($stream) use ($remainingSeconds): void {
        $remainingMicroseconds = max(1, (int) floor($remainingSeconds() * 1_000_000));
        $seconds = intdiv($remainingMicroseconds, 1_000_000);
        $microseconds = $remainingMicroseconds % 1_000_000;
        if (!stream_set_timeout($stream, $seconds, $microseconds)) {
            throw new RuntimeException('SMTP operation timeout could not be applied.');
        }
    };
    $errno = 0;
    $error = '';
    $stream = @stream_socket_client(
        $target,
        $errno,
        $error,
        min(10.0, $remainingSeconds()),
        STREAM_CLIENT_CONNECT,
        stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true]]),
    );
    if ($stream === false) {
        if (hrtime(true) >= $deadline) {
            throw new RuntimeException('SMTP delivery timed out.');
        }
        throw new RuntimeException('SMTP connection failed (network error ' . $errno . ').');
    }

    $stage = 'greeting';
    $readResponse = static function (array $expected) use ($stream, &$stage, $remainingSeconds, $setStreamTimeout, $deadline): void {
        $responseCode = null;
        do {
            $setStreamTimeout($stream);
            $line = fgets($stream, 4096);
            if ($line === false) {
                $metadata = stream_get_meta_data($stream);
                if ($metadata['timed_out'] || hrtime(true) >= $deadline) {
                    throw new RuntimeException('SMTP delivery timed out.');
                }
                throw new RuntimeException('SMTP ' . $stage . ($metadata['timed_out'] ? ' timed out.' : ' connection closed unexpectedly.'));
            }
            $remainingSeconds();
            if (!preg_match('/^(\d{3})([ -])/', $line, $matches)) {
                throw new RuntimeException('SMTP ' . $stage . ' returned an invalid response.');
            }
            $lineCode = (int) $matches[1];
            if ($responseCode !== null && $lineCode !== $responseCode) {
                throw new RuntimeException('SMTP ' . $stage . ' returned an inconsistent response.');
            }
            $responseCode = $lineCode;
        } while ($matches[2] === '-');

        if (!in_array($responseCode, $expected, true)) {
            throw new RuntimeException('SMTP ' . $stage . ' was rejected (response ' . $responseCode . ').');
        }
    };
    $write = static function (string $data) use ($stream, &$stage, $remainingSeconds, $setStreamTimeout, $deadline): void {
        $offset = 0;
        $length = strlen($data);
        while ($offset < $length) {
            $setStreamTimeout($stream);
            $written = fwrite($stream, substr($data, $offset));
            if ($written === false || $written === 0) {
                $metadata = stream_get_meta_data($stream);
                if ($metadata['timed_out'] || hrtime(true) >= $deadline) {
                    throw new RuntimeException('SMTP delivery timed out.');
                }
                throw new RuntimeException('SMTP ' . $stage . ' could not be written.');
            }
            $offset += $written;
            $remainingSeconds();
        }
    };
    $command = static function (string $data, array $expected, string $commandStage) use ($write, $readResponse, &$stage): void {
        $stage = $commandStage;
        $write($data . "\r\n");
        $readResponse($expected);
    };

    try {
        $readResponse([220]);
        $command('EHLO cpgiranezahealth.rw', [250], 'greeting');
        if ($config['smtp_tls'] === 'starttls') {
            $command('STARTTLS', [220], 'TLS negotiation');
            $setStreamTimeout($stream);
            $tlsEnabled = stream_socket_enable_crypto($stream, true, STREAM_CRYPTO_METHOD_TLS_CLIENT);
            $remainingSeconds();
            if (!$tlsEnabled) {
                throw new RuntimeException('SMTP TLS negotiation failed.');
            }
            $command('EHLO cpgiranezahealth.rw', [250], 'secure greeting');
        }
        if ($config['smtp_user'] !== '') {
            $command('AUTH LOGIN', [334], 'authentication');
            $command(base64_encode($config['smtp_user']), [334], 'authentication');
            $command(base64_encode($config['smtp_password']), [235], 'authentication');
        }
        $command('MAIL FROM:<' . $config['mail_from'] . '>', [250], 'sender');
        $command('RCPT TO:<' . $email . '>', [250, 251], 'recipient');
        $command('DATA', [354], 'message transfer');

        $subject = $purpose === 'verify' ? 'Verify your email' : 'Reset your password';
        $body = "From: CP Giraneza Health <{$config['mail_from']}>\r\n"
            . "To: <$email>\r\n"
            . "Subject: $subject\r\n"
            . "MIME-Version: 1.0\r\n"
            . "Content-Type: text/plain; charset=UTF-8\r\n\r\n"
            . "Your code is: $code\r\n"
            . "It expires in 15 minutes. If you did not request this, ignore this email.\r\n";
        $body = preg_replace('/(^|\r\n)\./', '$1..', $body);
        $stage = 'message acceptance';
        $write($body . ".\r\n");
        $readResponse([250]);
    } finally {
        fclose($stream);
    }
}

function apiGenerateEmailCode(): array
{
    $code = (string)random_int(100000,999999);
    return ['code' => $code, 'hash' => password_hash($code, PASSWORD_DEFAULT)];
}

function apiStoreEmailToken(PDO $pdo, int $userId, string $purpose, string $hash): void
{
    $pdo->prepare('INSERT INTO api_email_tokens(user_id,purpose,token_hash,expires_at,attempts) VALUES (?,?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 15 MINUTE),0) ON DUPLICATE KEY UPDATE token_hash=VALUES(token_hash),expires_at=VALUES(expires_at),attempts=0,created_at=CURRENT_TIMESTAMP')->execute([$userId,$purpose,$hash]);
}

function apiProcessEmailOutbox(PDO $pdo): bool
{
    $pdo->beginTransaction();
    try {
        $query = $pdo->query("SELECT id,user_id,purpose,token_hash,code_ciphertext,code_nonce,code_tag,attempts,max_attempts
            FROM api_email_outbox
            WHERE (status='queued' AND available_at<=UTC_TIMESTAMP())
               OR (status='processing' AND locked_until<=UTC_TIMESTAMP())
            ORDER BY available_at,id LIMIT 1 FOR UPDATE");
        $job = $query->fetch();
        if (!$job) {
            $pdo->commit();
            return false;
        }

        $attempt = (int) $job['attempts'] + 1;
        $leaseToken = bin2hex(random_bytes(16));
        $pdo->prepare("UPDATE api_email_outbox SET status='processing',attempts=?,locked_until=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 120 SECOND),lease_token=?
            WHERE id=?")
            ->execute([$attempt, $leaseToken, $job['id']]);
        $pdo->commit();
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $error;
    }

    $accountQuery = $pdo->prepare('SELECT email,email_verified,is_archived FROM health WHERE id=?');
    $accountQuery->execute([$job['user_id']]);
    $account = $accountQuery->fetch();
    $tokenQuery = $pdo->prepare('SELECT token_hash FROM api_email_tokens WHERE user_id=? AND purpose=? LIMIT 1');
    $tokenQuery->execute([$job['user_id'], $job['purpose']]);
    $token = $tokenQuery->fetch();
    $cancelReason = match (true) {
        !$account => 'account_missing',
        (bool) $account['is_archived'] => 'account_archived',
        $job['purpose'] === 'verify' && (bool) $account['email_verified'] => 'already_verified',
        !$token => 'token_missing',
        !hash_equals((string) $token['token_hash'], (string) $job['token_hash']) => 'token_mismatch',
        default => null,
    };
    if ($cancelReason !== null) {
        $pdo->prepare("UPDATE api_email_outbox SET status='cancelled',locked_until=NULL,lease_token=NULL,last_error_code=?
            WHERE id=? AND status='processing' AND lease_token=?")
            ->execute([$cancelReason, $job['id'], $leaseToken]);
        error_log('[carepath-api] Email outbox job cancelled. job_id=' . (int) $job['id'] . ' reason=' . $cancelReason);
        return true;
    }

    $pdo->beginTransaction();
    try {
        $currentToken = $pdo->prepare('SELECT token_hash FROM api_email_tokens
            WHERE user_id=? AND purpose=? AND token_hash=? FOR UPDATE');
        $currentToken->execute([$job['user_id'], $job['purpose'], $job['token_hash']]);
        $tokenIsCurrent = $currentToken->fetchColumn() !== false;
        if ($tokenIsCurrent) {
            $pdo->prepare("UPDATE api_email_tokens SET expires_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 15 MINUTE)
                WHERE user_id=? AND purpose=? AND token_hash=?")
                ->execute([$job['user_id'], $job['purpose'], $job['token_hash']]);
        }
        $pdo->commit();
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $error;
    }
    if (!$tokenIsCurrent) {
        $pdo->prepare("UPDATE api_email_outbox SET status='cancelled',locked_until=NULL,lease_token=NULL,last_error_code='token_superseded'
            WHERE id=? AND status='processing' AND lease_token=?")
            ->execute([$job['id'], $leaseToken]);
        error_log('[carepath-api] Email outbox job cancelled. job_id=' . (int) $job['id'] . ' reason=token_superseded');
        return true;
    }

    try {
        $code = apiDecryptEmailCode($job);
        apiSendCode((string) $account['email'], $code, (string) $job['purpose']);
    } catch (Throwable $error) {
        $failureCode = apiEmailDeliveryFailureCode($error);
        $maxAttempts = (int) $job['max_attempts'];
        if ($attempt >= $maxAttempts) {
            $pdo->prepare("UPDATE api_email_outbox SET status='failed',locked_until=NULL,lease_token=NULL,last_error_code=?
                WHERE id=? AND status='processing' AND lease_token=?")
                ->execute([$failureCode, $job['id'], $leaseToken]);
            error_log('[carepath-api] Email outbox delivery exhausted retries. job_id=' . (int) $job['id'] . ' failure_code=' . $failureCode);
        } else {
            $delay = apiEmailOutboxRetryDelay($attempt);
            $pdo->prepare("UPDATE api_email_outbox SET status='queued',available_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL {$delay} SECOND),
                locked_until=NULL,lease_token=NULL,last_error_code=?
                WHERE id=? AND status='processing' AND lease_token=?")
                ->execute([$failureCode, $job['id'], $leaseToken]);
            error_log('[carepath-api] Email outbox delivery will retry. job_id=' . (int) $job['id'] . ' attempt=' . $attempt . ' failure_code=' . $failureCode);
        }

        return true;
    }

    $pdo->prepare("UPDATE api_email_outbox SET status='sent',sent_at=UTC_TIMESTAMP(),locked_until=NULL,lease_token=NULL,last_error_code=NULL
        WHERE id=? AND status='processing' AND lease_token=?")
        ->execute([$job['id'], $leaseToken]);

    return true;
}

function apiEmailAction(PDO $pdo, string $path, array $body): never
{
    $email = strtolower(trim((string)($body['email'] ?? '')));
    if (!filter_var($email,FILTER_VALIDATE_EMAIL)) apiFail('Enter a valid email.',422,'VALIDATION_ERROR');
    $purpose = str_contains($path,'password') ? 'reset' : 'verify';
    $lookup = $pdo->prepare('SELECT id,email,email_verified,is_archived FROM health WHERE email=?'); $lookup->execute([$email]); $account=$lookup->fetch();
    if (in_array($path,['/auth/resend-verification','/auth/request-password-reset'],true)) {
        $idempotencyHash = apiEmailRequestIdempotencyHash();
        apiReplayEmailRequest($pdo, $idempotencyHash, $email, $purpose);
        $configurationError = apiMailConfigurationError();
        if ($configurationError !== null) {
            apiFail('Email service is not configured. ' . $configurationError, 503, 'EMAIL_UNAVAILABLE');
        }
        $outboxConfigurationError = apiEmailOutboxConfigurationError();
        if ($outboxConfigurationError !== null) {
            apiFail('Email delivery is temporarily unavailable. ' . $outboxConfigurationError, 503, 'EMAIL_UNAVAILABLE');
        }
        apiRateLimit($pdo, 'email:' . $path, 10);
        if ($account && !$account['is_archived'] && ($purpose === 'reset' || !$account['email_verified'])) {
            $pdo->beginTransaction();
            try {
                $freshAccount = $pdo->prepare('SELECT id,email,email_verified,is_archived FROM health WHERE id=? FOR UPDATE');
                $freshAccount->execute([$account['id']]);
                $lockedAccount = $freshAccount->fetch();
                if (
                    !$lockedAccount
                    || strtolower((string) $lockedAccount['email']) !== $email
                    || $lockedAccount['is_archived']
                    || ($purpose === 'verify' && $lockedAccount['email_verified'])
                ) {
                    $pdo->rollBack();
                    apiReply(['ok' => true, 'message' => 'If the account is eligible, an email has been queued.']);
                }
                if ($path === '/auth/resend-verification') {
                    $recentToken = $pdo->prepare('SELECT TIMESTAMPDIFF(SECOND, created_at, CURRENT_TIMESTAMP) AS age_seconds
                        FROM api_email_tokens WHERE user_id=? AND purpose=? FOR UPDATE');
                    $recentToken->execute([(int) $lockedAccount['id'], $purpose]);
                    $tokenAge = $recentToken->fetchColumn();
                    if ($tokenAge !== false && (int) $tokenAge < 60) {
                        $retryAfterSeconds = max(1, 60 - (int) $tokenAge);
                        $pdo->rollBack();
                        apiReply([
                            'error' => 'Please wait before requesting another verification email.',
                            'code' => 'RESEND_COOLDOWN',
                            'retryAfterSeconds' => $retryAfterSeconds,
                        ], 429);
                    }
                }
                $queued = apiQueueEmailOutbox($pdo, (int) $lockedAccount['id'], $purpose, $idempotencyHash);
                $pdo->commit();
            } catch (Throwable $error) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                if ($error instanceof PDOException && $error->getCode() === '23000') {
                    apiReplayEmailRequest($pdo, $idempotencyHash, $email, $purpose);
                }
                error_log('[carepath-api] Email request could not be queued.');
                apiFail('Email request could not be queued. Please try again later.', 503, 'EMAIL_UNAVAILABLE');
            }
            apiReply(['ok' => true, 'status' => $queued['status'], 'message' => 'Email queued for delivery.'], 202);
        }
        apiReply(['ok'=>true,'message'=>'If the account is eligible, an email has been queued.']);
    }
    $code=(string)($body['code'] ?? '');
    if (!preg_match('/^\d{6}$/',$code)) apiFail('Enter the six-digit code.',422,'INVALID_CODE');
    $password=(string)($body['password'] ?? '');
    if ($purpose==='reset' && (strlen($password)<8 || strlen($password)>1024)) apiFail('Password must have 8 to 1024 characters.',422,'VALIDATION_ERROR');
    $pdo->beginTransaction();
    $query=$pdo->prepare('SELECT * FROM api_email_tokens WHERE user_id=? AND purpose=? AND expires_at>UTC_TIMESTAMP() FOR UPDATE');
    $query->execute([$account['id'] ?? 0,$purpose]); $token=$query->fetch();
    if (!$account || $account['is_archived'] || !$token || $token['attempts']>=5 || !password_verify($code,$token['token_hash'])) {
        if ($token) $pdo->prepare('UPDATE api_email_tokens SET attempts=attempts+1 WHERE id=?')->execute([$token['id']]);
        $pdo->commit(); apiFail('The code is invalid or expired.',422,'INVALID_CODE');
    }
    if ($purpose==='verify') {
        $pdo->prepare("UPDATE health SET email_verified=1, status=CASE
            WHEN LOWER(role)='student' AND UPPER(status)='PENDING' THEN 'ACTIVE'
            ELSE status
        END WHERE id=?")->execute([$account['id']]);
    }
    else {
        $pdo->prepare('UPDATE health SET password_hash=? WHERE id=?')->execute([password_hash($password,PASSWORD_DEFAULT),$account['id']]);
        $pdo->prepare('DELETE FROM api_sessions WHERE user_id=?')->execute([$account['id']]);
    }
    $pdo->prepare('DELETE FROM api_email_tokens WHERE id=?')->execute([$token['id']]); $pdo->commit();
    apiReply(['ok'=>true]);
}
