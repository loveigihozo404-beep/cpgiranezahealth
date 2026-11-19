<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/config.php';

$email = strtolower(trim((string) getenv('CPGH_ADMIN_EMAIL')));
$password = (string) getenv('CPGH_ADMIN_PASSWORD');
if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($password) < 14 || strlen($password) > 1024) {
    fwrite(STDERR, "Set CPGH_ADMIN_EMAIL and a unique CPGH_ADMIN_PASSWORD of 14 to 1024 characters before running this CLI-only script.\n");
    exit(2);
}

try {
    $pdo = appDatabase();
    $lookup = $pdo->prepare("SELECT id FROM health WHERE email = ? AND LOWER(role) = 'admin' LIMIT 1");
    $lookup->execute([$email]);
    $account = $lookup->fetch();
    if (!$account) {
        fwrite(STDERR, "No administrator account exists for that email. No account was changed.\n");
        exit(3);
    }

    $pdo->beginTransaction();
    $update = $pdo->prepare('UPDATE health SET password_hash = ? WHERE id = ?');
    $update->execute([password_hash($password, PASSWORD_DEFAULT), (int) $account['id']]);
    $pdo->prepare('DELETE FROM api_sessions WHERE user_id = ?')->execute([(int) $account['id']]);
    $pdo->commit();
    fwrite(STDOUT, "Administrator password updated. Sign in with the new password.\n");
} catch (Throwable $error) {
    if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) {
        $pdo->rollBack();
    }
    fwrite(STDERR, "Administrator password could not be updated: {$error->getMessage()}\n");
    exit(1);
}
