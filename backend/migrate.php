<?php
declare(strict_types=1);
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require __DIR__ . '/config.php';
$pdo = appDatabase();
$pdo->exec('CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(160) PRIMARY KEY, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB');
foreach (glob(__DIR__ . '/migrations/*.sql') as $file) {
    $version = basename($file);
    $check = $pdo->prepare('SELECT version FROM schema_migrations WHERE version = ?');
    $check->execute([$version]);
    if ($check->fetch()) { echo "Already applied: $version\n"; continue; }
    // MariaDB DDL commits implicitly. Each statement is restart-safe; never claim atomic DDL.
    $pdo->exec(file_get_contents($file));
    $pdo->prepare('INSERT INTO schema_migrations(version) VALUES (?)')->execute([$version]);
    echo "Applied: $version\n";
}
