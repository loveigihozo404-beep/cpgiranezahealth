<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require __DIR__ . '/config.php';
$pdo = appDatabase();
$pdo->exec('CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(160) PRIMARY KEY, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB');
$files = glob(__DIR__ . '/migrations/*.sql') ?: [];
sort($files, SORT_STRING);
foreach ($files as $file) {
    $version = basename($file);
    $check = $pdo->prepare('SELECT version FROM schema_migrations WHERE version = ?');
    $check->execute([$version]);
    if ($check->fetch()) { echo "Already applied: $version\n"; continue; }
    $sql = file_get_contents($file);
    if (!is_string($sql) || trim($sql) === '') {
        throw new RuntimeException("Migration file is empty or unreadable: $version");
    }
    // MariaDB DDL commits implicitly. A failure can leave partial DDL; record nothing
    // so an operator can inspect the schema before deciding whether a retry is safe.
    try {
        $pdo->exec($sql);
    } catch (Throwable $error) {
        fwrite(STDERR, "Migration failed or was not recorded: $version\n");
        throw $error;
    }
    $pdo->prepare('INSERT INTO schema_migrations(version) VALUES (?)')->execute([$version]);
    echo "Applied: $version\n";
}
