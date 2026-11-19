<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/config.php';

$email = strtolower(trim((string) getenv('CPGH_ADMIN_EMAIL')));
$password = (string) getenv('CPGH_ADMIN_PASSWORD');
if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($password) < 14) {
    fwrite(STDERR, "Set CPGH_ADMIN_EMAIL and a unique CPGH_ADMIN_PASSWORD of at least 14 characters before running this CLI-only script.\n");
    exit(2);
}

try {
    $pdo = appDatabase();
    $lookup = $pdo->prepare('SELECT id FROM health WHERE email = ? LIMIT 1');
    $lookup->execute([$email]);
    if ($lookup->fetch()) {
        fwrite(STDERR, "An account already exists for that email. No account was changed.\n");
        exit(3);
    }

    $name = trim((string) (getenv('CPGH_ADMIN_NAME') ?: 'Local Administrator'));
    $parts = preg_split('/\s+/', $name, 2) ?: [];
    $firstName = $parts[0] ?? 'Local';
    $lastName = $parts[1] ?? 'Administrator';
    $insert = $pdo->prepare("INSERT INTO health (first_name,last_name,email,password_hash,role,email_verified,name,status)
        VALUES (?,?,?,?,'admin',1,?,'active')");
    $insert->execute([$firstName, $lastName, $email, password_hash($password, PASSWORD_DEFAULT), $name]);
    $id = (int) $pdo->lastInsertId();
    $pdo->prepare('INSERT INTO student_profiles (user_id) VALUES (?)')->execute([$id]);
    fwrite(STDOUT, "Created local administrator account $email (id $id).\n");
} catch (Throwable $error) {
    fwrite(STDERR, "Administrator account could not be created: {$error->getMessage()}\n");
    exit(1);
}
