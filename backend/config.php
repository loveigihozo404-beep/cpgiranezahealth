<?php
declare(strict_types=1);

function appIsTestRuntime(): bool
{
    $runtime = strtolower(trim((string) (getenv('CPGH_ENV') ?: '')));
    return $runtime === 'test'
        || ($runtime === '' && (int) ($_SERVER['SERVER_PORT'] ?? 0) === 4001);
}

function appConfig(): array
{
    $dbName = getenv('CPGH_DB_NAME');
    $smtpTimeout = getenv('CPGH_SMTP_TIMEOUT_SECONDS');
    $privateStorage = getenv('CPGH_PRIVATE_STORAGE');
    if ($privateStorage === false || trim($privateStorage) === '') {
        $runtime = strtolower(trim((string) (getenv('CPGH_ENV') ?: 'development')));
        if ($runtime === 'development') {
            $privateStorage = dirname(__DIR__, 3) . DIRECTORY_SEPARATOR . 'private' . DIRECTORY_SEPARATOR . 'cpgiranezahealth';
        } else {
            $privateStorage = '';
        }
    }
    if (appIsTestRuntime()) {
        $dbName = $dbName === false ? '' : trim($dbName);
    } else {
        $dbName = $dbName ?: 'giranezahealth';
    }
    $smtpTimeout = $smtpTimeout === false ? 15 : filter_var($smtpTimeout, FILTER_VALIDATE_INT);

    return [
        'db_host' => getenv('CPGH_DB_HOST') ?: '127.0.0.1',
        'db_port' => getenv('CPGH_DB_PORT') ?: '3306',
        'db_name' => $dbName,
        'db_user' => getenv('CPGH_DB_USER') ?: 'root',
        'db_password' => getenv('CPGH_DB_PASSWORD') ?: '',
        'google_client_id' => getenv('CPGH_GOOGLE_CLIENT_ID') ?: '',
        'session_days' => max(1, (int) (getenv('CPGH_SESSION_DAYS') ?: 7)),
        'environment' => getenv('CPGH_ENV') ?: 'development',
        'private_storage' => $privateStorage,
        'smtp_host' => getenv('CPGH_SMTP_HOST') ?: '',
        'smtp_port' => (int) (getenv('CPGH_SMTP_PORT') ?: 587),
        'smtp_user' => getenv('CPGH_SMTP_USER') ?: '',
        'smtp_password' => getenv('CPGH_SMTP_PASSWORD') ?: '',
        'mail_from' => getenv('CPGH_MAIL_FROM') ?: '',
        'smtp_tls' => getenv('CPGH_SMTP_TLS') ?: 'starttls',
        'smtp_timeout_seconds' => $smtpTimeout,
        'email_outbox_key' => getenv('CPGH_EMAIL_OUTBOX_KEY') ?: '',
        'allowed_origins' => array_filter(array_map('trim', explode(',', getenv('CPGH_ALLOWED_ORIGINS') ?: 'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5175,http://localhost:5175'))),
    ];
}

function appDatabase(): PDO
{
    $config = appConfig();
    if (appIsTestRuntime()) {
        if ($config['db_name'] === '') {
            throw new RuntimeException('CPGH_DB_NAME must be set explicitly for isolated test mode.');
        }
        if (strcasecmp($config['db_name'], 'giranezahealth') === 0) {
            throw new RuntimeException('Isolated test mode cannot use the production database.');
        }
    }

    static $pdo;
    if ($pdo instanceof PDO) {
        return $pdo;
    }

    $dsn = sprintf(
        'mysql:host=%s;port=%s;dbname=%s;charset=utf8mb4',
        $config['db_host'],
        $config['db_port'],
        $config['db_name'],
    );
    $pdo = new PDO($dsn, $config['db_user'], $config['db_password'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);

    return $pdo;
}
