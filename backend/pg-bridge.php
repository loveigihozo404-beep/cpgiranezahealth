<?php
declare(strict_types=1);

// Local-only JSON-lines adapter for the shared TypeScript PostgreSQL API.
// Credentials are inherited from the parent process and never included in output.
$dsn = getenv('CPGH_LOCAL_PG_DSN') ?: '';
$user = getenv('CPGH_LOCAL_PG_USER') ?: '';
$password = getenv('CPGH_LOCAL_PG_PASSWORD') ?: '';
$token = getenv('CPGH_LOCAL_PG_BRIDGE_TOKEN') ?: '';
if ($dsn === '' || $user === '' || !preg_match('/^pgsql:host=(?:localhost|127\.0\.0\.1|::1);port=\d+;dbname=cpgh_(?:local|test|preview)_[a-z0-9_]+(?:;.*)?$/i', $dsn)) {
    fwrite(STDERR, "PostgreSQL bridge configuration is incomplete.\n");
    exit(2);
}

require_once __DIR__ . '/pg-sql.php';
try {
    $pdo = new PDO($dsn, $user, $password, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
} catch (Throwable) {
    fwrite(STDERR, "PostgreSQL bridge could not connect. Check the local isolated database and credentials.\n");
    exit(3);
}

function cpghRunBridgeQuery(PDO $pdo, array $request): array
{
    if (!isset($request['sql']) || !is_string($request['sql']) || !is_array($request['params'] ?? null)) {
        return ['error' => 'invalid_request'];
    }
    try {
        foreach ($request['params'] as &$param) {
            if (is_array($param) && count($param) === 1 && isset($param['__cpgh_binary_base64']) && is_string($param['__cpgh_binary_base64'])) {
                $binary = base64_decode($param['__cpgh_binary_base64'], true);
                if ($binary === false) throw new InvalidArgumentException('Invalid binary bind.');
                $param = '\\x' . bin2hex($binary);
            }
        }
        unset($param);
        [$sql, $params] = cpghCompilePgParameters($request['sql'], $request['params']);
        $statement = $pdo->prepare($sql);
        $statement->execute($params);
        $rows = $statement->columnCount() > 0 ? $statement->fetchAll() : [];
        foreach ($rows as &$row) {
            foreach ($row as &$value) {
                if (is_resource($value)) {
                    $binary = stream_get_contents($value);
                    if (!is_string($binary)) throw new RuntimeException('Unable to read a binary result.');
                    $value = '\\x' . bin2hex($binary);
                }
            }
            unset($value);
        }
        unset($row);
        return ['rows' => $rows];
    } catch (Throwable $error) {
        // SQL text, parameters and driver messages may contain private data.
        $code = (string)$error->getCode();
        return ['error' => 'query_failed', 'sqlstate' => preg_match('/^[0-9A-Z]{5}$/', $code) ? $code : null];
    }
}

if (PHP_SAPI !== 'cli') {
    $remote = (string)($_SERVER['REMOTE_ADDR'] ?? '');
    $authorization = (string)($_SERVER['HTTP_AUTHORIZATION'] ?? '');
    $body = file_get_contents('php://input', false, null, 0, 200_001);
    if (!in_array($remote, ['127.0.0.1', '::1'], true) || strlen($token) < 32
        || !hash_equals('Bearer ' . $token, $authorization) || !is_string($body) || strlen($body) > 200_000
        || ($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
        http_response_code(403);
        exit;
    }
    $request = json_decode($body, true);
    if (!is_array($request)) { http_response_code(400); exit; }
    $result = cpghRunBridgeQuery($pdo, $request);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($result, JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR);
    exit;
}

while (($line = fgets(STDIN)) !== false) {
    $request = json_decode($line, true);
    $result = cpghRunBridgeQuery($pdo, is_array($request) ? $request : []);
    echo json_encode(['id' => $request['id'] ?? null, ...$result], JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR) . "\n";
    fflush(STDOUT);
}
