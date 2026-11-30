<?php
declare(strict_types=1);

/**
 * One-account, one-shot Production MariaDB -> Neon Preview copy.
 * This script never writes to MariaDB. Dry-run performs no DML on either DB.
 * Run only after independently confirming the Neon branch in the Neon console.
 */

const PREVIEW_LOCK_NAME = 'cpgh-prod-admin-copy-v1';
require_once __DIR__ . '/copy-production-admin-to-preview-guards.php';

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit(1);
}

function stop(string $message): never
{
    throw new RuntimeException($message);
}

function requiredEnv(string $name): string
{
    $value = getenv($name);
    if ($value === false || trim($value) === '') stop("Required setting missing: {$name}");
    return trim($value);
}

function readHidden(string $prompt): string
{
    if (DIRECTORY_SEPARATOR === '\\') {
        // PowerShell collects hidden input; plaintext crosses only an in-memory pipe.
        $script = '$s=Read-Host -Prompt ' . var_export(rtrim($prompt), true) . ' -AsSecureString;'
            . '$b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s);'
            . 'try{[Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($b))}'
            . 'finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)}';
        $pipes = [];
        $process = proc_open(['powershell.exe', '-NoLogo', '-NoProfile', '-Command', $script], [
            0 => ['file', 'NUL', 'r'], 1 => ['pipe', 'w'], 2 => ['file', 'NUL', 'w'],
        ], $pipes);
        if (!is_resource($process)) stop('Could not start secure Windows input.');
        $value = stream_get_contents($pipes[1]);
        fclose($pipes[1]);
        if (proc_close($process) !== 0 || !is_string($value)) stop('Secure input was cancelled.');
        return trim($value);
    }
    if (!defined('STDIN')) stop('An interactive terminal is required.');
    fwrite(STDERR, $prompt);
    $state = shell_exec('stty -g 2>/dev/null');
    if (!is_string($state) || trim($state) === '') stop('Could not enable hidden terminal input.');
    shell_exec('stty -echo');
    try {
        $line = fgets(STDIN);
        if ($line === false) stop('Input was cancelled.');
        return trim($line);
    } finally {
        shell_exec('stty ' . escapeshellarg(trim($state)));
        fwrite(STDERR, "\n");
    }
}

function validateSourceSchema(PDO $db): void
{
    $expected = [
        'id' => ['bigint', 'bigint unsigned', null],
        'first_name' => ['varchar', 'varchar(100)', 100],
        'last_name' => ['varchar', 'varchar(100)', 100],
        'email' => ['varchar', 'varchar(255)', 255],
        'password_hash' => ['varchar', 'varchar(255)', 255],
        'role' => ['varchar', 'varchar(20)', 20],
        'email_verified' => ['tinyint', 'tinyint(1)', null],
        'name' => ['varchar', 'varchar(160)', 160],
        'status' => ['varchar', 'varchar(20)', 20],
        'is_archived' => ['tinyint', 'tinyint(1)', null],
    ];
    $stmt = $db->query("SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, CHARACTER_MAXIMUM_LENGTH, IS_NULLABLE, EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'health'");
    $actual = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $column) $actual[strtolower((string)$column['COLUMN_NAME'])] = $column;
    foreach ($expected as $name => [$type, $columnType, $length]) {
        $column = $actual[$name] ?? null;
        if (!$column || strtolower((string)$column['DATA_TYPE']) !== $type || strtolower((string)$column['COLUMN_TYPE']) !== $columnType) {
            stop('Production health schema does not match the reviewed MariaDB definition.');
        }
        if ($length !== null && (int)$column['CHARACTER_MAXIMUM_LENGTH'] !== $length) stop('Production health schema length mismatch.');
        if (strtolower((string)$column['IS_NULLABLE']) !== 'no') stop('A required Production health column allows NULL unexpectedly.');
    }
    if (!str_contains(strtolower((string)$actual['id']['EXTRA']), 'auto_increment')) stop('Production health.id is not AUTO_INCREMENT.');
}

function validateReadOnlySourceRole(PDO $db): void
{
    $grants = $db->query('SHOW GRANTS')->fetchAll(PDO::FETCH_COLUMN);
    if (!cpghReadOnlyGrantSet($grants)) stop('Production connection grants are not strictly read-only.');
}

function loadPreviewDatabaseConfig(): array
{
    $path = dirname(__DIR__, 2) . DIRECTORY_SEPARATOR . '.env.branch-preview.local';
    $contents = @file_get_contents($path);
    if (!is_string($contents)) stop('The local Preview environment file is unavailable.');
    $values = [];
    foreach (preg_split('/\r\n|\n|\r/', $contents) ?: [] as $line) {
        if (!preg_match('/^\s*(?:export\s+)?DATABASE_URL\s*=\s*(.*?)\s*$/', $line, $match)) continue;
        $value = trim($match[1]);
        if (strlen($value) >= 2 && (($value[0] === '"' && $value[strlen($value) - 1] === '"')
            || ($value[0] === "'" && $value[strlen($value) - 1] === "'"))) {
            $value = substr($value, 1, -1);
        } elseif (str_starts_with($value, '"') || str_starts_with($value, "'")) {
            // Treat malformed candidates independently; another entry may be valid.
            $values[] = '';
            continue;
        }
        $values[] = $value;
    }
    unset($contents, $line, $match);
    try {
        $config = cpghSelectPreviewDatabaseUrl($values);
    } catch (Throwable) {
        unset($values);
        stop('Exactly one valid Preview database URL must match the approved target.');
    }
    unset($values);
    return $config;
}

function validatePreviewSchema(PDO $db): void
{
    $expected = [
        'id' => ['numeric', 20, 0],
        'first_name' => ['character varying', 100, null],
        'last_name' => ['character varying', 100, null],
        'email' => ['character varying', 255, null],
        'password_hash' => ['character varying', 255, null],
        'role' => ['character varying', 20, null],
        'email_verified' => ['smallint', null, null],
        'name' => ['character varying', 160, null],
        'status' => ['character varying', 20, null],
        'is_archived' => ['smallint', null, null],
    ];
    $stmt = $db->query("SELECT column_name, data_type, character_maximum_length, numeric_precision, numeric_scale, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'health'");
    $actual = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $column) $actual[(string)$column['column_name']] = $column;
    foreach ($expected as $name => [$type, $length, $scale]) {
        $column = $actual[$name] ?? null;
        if (!$column || strtolower((string)$column['data_type']) !== $type) stop('Preview health schema does not match the reviewed PostgreSQL definition.');
        if ($length !== null && (int)($type === 'numeric' ? $column['numeric_precision'] : $column['character_maximum_length']) !== $length) stop('Preview health schema precision or length mismatch.');
        if ($scale !== null && (int)$column['numeric_scale'] !== $scale) stop('Preview health ID scale mismatch.');
        if (strtolower((string)$column['is_nullable']) !== 'no') stop('A required Preview health column allows NULL unexpectedly.');
    }
    if (!str_contains((string)$actual['id']['column_default'], 'health_id_seq')) stop('Preview health.id does not use the expected sequence.');
    $sequence = $db->query("SELECT pg_get_serial_sequence('public.health', 'id')")->fetchColumn();
    if ($sequence !== 'public.health_id_seq') stop('Preview health ID sequence ownership is not as expected.');
    $indexRows = $db->query("SELECT i.indisunique AS is_unique, i.indisvalid AS is_valid, i.indisready AS is_ready, i.indislive AS is_live, (i.indpred IS NULL) AS is_non_partial, i.indnkeyatts AS key_attributes, i.indnatts AS total_attributes, am.amname AS access_method, pg_get_expr(i.indexprs, i.indrelid) AS key_expression FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid JOIN pg_am am ON am.oid = idx.relam WHERE i.indrelid = 'public.health'::regclass")->fetchAll(PDO::FETCH_ASSOC);
    cpghRequireFullUniqueEmailIndex($indexRows);
    $migration = $db->query("SELECT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0001_initial_schema')")->fetchColumn();
    if (!in_array($migration, [true, 't', 'true', '1', 1], true)) stop('Expected Preview schema migration is not recorded.');
}

function neonApiGet(string $path, string $token): array
{
    if (!str_starts_with($path, '/projects') || str_contains($path, '..')) stop('Neon API path validation failed.');
    if (strlen($token) > 4096 || preg_match('/[\r\n]/', $token)) stop('Neon API token format is invalid.');
    $context = stream_context_create([
        'http' => [
            'method' => 'GET',
            'header' => "Accept: application/json\r\nAuthorization: Bearer {$token}\r\n",
            'timeout' => 15,
            'ignore_errors' => true,
            'follow_location' => 0,
            'max_redirects' => 0,
        ],
        'ssl' => ['verify_peer' => true, 'verify_peer_name' => true],
    ]);
    $body = @file_get_contents('https://console.neon.tech/api/v2' . $path, false, $context, 0, 2_000_000);
    $headers = $http_response_header ?? [];
    $status = 0;
    foreach ($headers as $header) if (preg_match('/^HTTP\/\S+\s+(\d{3})/', $header, $match)) $status = (int)$match[1];
    if ($body === false || $status !== 200) stop('Authenticated Neon control-plane verification failed.');
    try {
        $decoded = json_decode($body, true, 64, JSON_THROW_ON_ERROR);
    } catch (Throwable) {
        stop('Neon control-plane response was not valid JSON.');
    }
    if (!is_array($decoded)) stop('Neon control-plane response shape was invalid.');
    return $decoded;
}

function neonApiList(string $path, string $collection, string $token): array
{
    $all = [];
    $cursor = null;
    for ($page = 0; $page < 50; $page++) {
        $query = ['limit' => 400];
        if ($cursor !== null) $query['cursor'] = $cursor;
        $separator = str_contains($path, '?') ? '&' : '?';
        $result = neonApiGet($path . $separator . http_build_query($query), $token);
        if (!isset($result[$collection]) || !is_array($result[$collection])) stop('Neon control-plane list response was incomplete.');
        $all = [...$all, ...$result[$collection]];
        $next = $result['pagination']['cursor'] ?? $result['pagination']['next'] ?? null;
        if (!is_string($next) || $next === '' || $next === $cursor) return $all;
        $cursor = $next;
    }
    stop('Neon control-plane pagination exceeded its safety limit.');
}

function verifyNeonControlPlane(string $token, string $host, string $database, string $role): void
{
    $projects = neonApiList('/projects', 'projects', $token);
    $projectMatches = array_values(array_filter($projects, static fn($p) => is_array($p)
        && ($p['name'] ?? null) === CPGH_EXPECTED_NEON_PROJECT_NAME
        && is_string($p['id'] ?? null) && $p['id'] !== ''));
    if (count($projectMatches) !== 1) stop('Expected Neon project is missing or ambiguous; project ID cannot be trusted.');
    $projectId = rawurlencode($projectMatches[0]['id']);
    $branchId = rawurlencode(CPGH_EXPECTED_NEON_BRANCH_ID);
    $branchPath = '/projects/' . $projectId . '/branches';
    $branches = neonApiList($branchPath, 'branches', $token);
    $endpoints = neonApiList($branchPath . '/' . $branchId . '/endpoints', 'endpoints', $token);
    $databases = neonApiList($branchPath . '/' . $branchId . '/databases', 'databases', $token);
    $roles = neonApiList($branchPath . '/' . $branchId . '/roles', 'roles', $token);
    try {
        cpghVerifyNeonMetadata($projects, $branches, $endpoints, $databases, $roles, $host, $database, $role);
    } catch (Throwable) {
        stop('Neon project, branch, endpoint, database, or role did not match the independently verified Preview target.');
    }
}

function main(array $argv): void
{
    $dryRun = in_array('--dry-run', $argv, true);
    $apply = in_array('--apply', $argv, true);
    if ($dryRun === $apply || count($argv) !== 2) stop('Choose exactly one mode: --dry-run or --apply.');

    $email = readHidden('Admin email to select (hidden input): ');
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 255) stop('Email input is invalid.');

    $previewConfig = loadPreviewDatabaseConfig();

    $myHost = requiredEnv('CPGH_MARIADB_HOST');
    $myPort = requiredEnv('CPGH_MARIADB_PORT');
    $myDb = requiredEnv('CPGH_MARIADB_DATABASE');
    if ($myDb !== 'giranezahealth' || !ctype_digit($myPort) || (int)$myPort < 1 || (int)$myPort > 65535) stop('Production source identity settings are invalid.');
    $mysql = new PDO("mysql:host={$myHost};port={$myPort};dbname={$myDb};charset=utf8mb4", requiredEnv('CPGH_MARIADB_USER'), requiredEnv('CPGH_MARIADB_PASSWORD'), [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);

    $pgHost = $previewConfig['host'];
    $pgPort = (string)$previewConfig['port'];
    $pgDb = $previewConfig['database'];
    $pgUser = $previewConfig['username'];
    $pgPassword = $previewConfig['password'];
    unset($previewConfig);
    $neonToken = requiredEnv('NEON_API_KEY');
    verifyNeonControlPlane($neonToken, $pgHost, $pgDb, $pgUser);
    unset($neonToken);

    $pg = new PDO("pgsql:host={$pgHost};port={$pgPort};dbname={$pgDb};sslmode=verify-full", $pgUser, $pgPassword, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    unset($pgPassword);

    $sourceOpen = false;
    $targetOpen = false;
    $applyState = 'not_committed';
    $sourceCleanupFailed = false;
    try {
        // SESSION READ ONLY applies to the next MariaDB transaction. No source DML exists below.
        validateReadOnlySourceRole($mysql);
        $mysql->exec('SET SESSION TRANSACTION READ ONLY');
        if (!$mysql->beginTransaction()) stop('Could not start the read-only Production transaction.');
        $sourceOpen = true;
        validateSourceSchema($mysql);
        $select = $mysql->prepare("SELECT first_name, last_name, email, password_hash, role, email_verified, name, status, is_archived FROM health WHERE lower(email) = lower(?) AND upper(role) = 'ADMIN' LIMIT 2");
        $select->execute([$email]);
        $accounts = $select->fetchAll();
        if (count($accounts) !== 1) stop('Production did not return exactly one matching Admin account.');
        $account = $accounts[0];
        $hash = (string)$account['password_hash'];
        if (!preg_match('/^\$2[aby]\$(?:0[4-9]|1[0-6])\$[.\/A-Za-z0-9]{53}$/D', $hash)) stop('The existing password hash format is unsupported.');
        if (strtoupper((string)$account['role']) !== 'ADMIN'
            || !in_array(strtoupper((string)$account['status']), ['ACTIVE', 'APPROVED'], true)
            || !in_array((string)$account['email_verified'], ['1'], true)
            || !in_array((string)$account['is_archived'], ['0'], true)
            || trim((string)$account['first_name']) === '' || trim((string)$account['last_name']) === ''
            || trim((string)$account['name']) === '' || (string)$account['email'] === '' || $hash === '') {
            stop('The selected account does not meet the required Admin eligibility checks.');
        }

        if (!$pg->beginTransaction()) stop('Could not start the Preview transaction.');
        $targetOpen = true;
        $pg->query("SELECT pg_advisory_xact_lock(hashtext('" . PREVIEW_LOCK_NAME . "'))");
        $identity = $pg->query("SELECT current_database() AS database_name, current_user AS database_role, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser")->fetch();
        if (!$identity || $identity['database_name'] !== $pgDb || $identity['database_role'] !== $pgUser
            || in_array($identity['is_superuser'], [true, 't', 'true', '1', 1], true)) {
            stop('Connected Preview database identity is not the guarded non-superuser target.');
        }
        validatePreviewSchema($pg);

        $duplicate = $pg->prepare('SELECT EXISTS (SELECT 1 FROM public.health WHERE lower(email) = lower(:email))');
        $duplicate->execute(['email' => $account['email']]);
        if (in_array($duplicate->fetchColumn(), [true, 't', 'true', '1', 1], true)) stop('A matching Preview account already exists; no changes made.');

        if ($dryRun) {
            if (!$pg->rollBack()) stop('Preview dry-run rollback could not be confirmed.');
            $targetOpen = false;
            if (!$mysql->rollBack()) stop('Production read-only rollback could not be confirmed.');
            $sourceOpen = false;
            fwrite(STDOUT, "PASS: one eligible Admin matched; both schemas and Preview guards passed; no data changed.\n");
            return;
        }

        $insert = $pg->prepare('INSERT INTO public.health (first_name, last_name, email, password_hash, role, email_verified, name, status, is_archived) VALUES (:first_name, :last_name, :email, :password_hash, :role, :email_verified, :name, :status, :is_archived) RETURNING id::text');
        $insert->execute([
            'first_name' => $account['first_name'], 'last_name' => $account['last_name'],
            'email' => $account['email'], 'password_hash' => $hash, 'role' => 'admin',
            'email_verified' => (int)$account['email_verified'], 'name' => $account['name'],
            'status' => $account['status'], 'is_archived' => (int)$account['is_archived'],
        ]);
        if ($insert->rowCount() !== 1 || $insert->fetchColumn() === false) stop('Preview did not confirm exactly one inserted account.');
        $applyState = 'commit_attempted';
        if (!$pg->commit()) stop('Preview commit acknowledgement was not received.');
        $applyState = 'committed';
        $targetOpen = false;
        try {
            if (!$mysql->rollBack()) $sourceCleanupFailed = true;
        } catch (Throwable) {
            $sourceCleanupFailed = true;
        }
        $sourceOpen = false;
        if ($sourceCleanupFailed) {
            fwrite(STDERR, cpghApplyOutcomeMessage($applyState, true) . "\n");
            exit(2);
        }
        fwrite(STDOUT, "PASS: exactly one Admin account copied to the guarded Preview database. No account data was displayed.\n");
    } catch (Throwable $error) {
        if ($targetOpen && $pg->inTransaction()) $pg->rollBack();
        if ($sourceOpen && $mysql->inTransaction()) {
            try { $mysql->rollBack(); } catch (Throwable) { $sourceCleanupFailed = true; }
        }
        if ($applyState !== 'not_committed') {
            fwrite(STDERR, cpghApplyOutcomeMessage($applyState, $sourceCleanupFailed) . "\n");
            exit(2);
        }
        throw $error;
    } finally {
        $pg = null;
        $mysql = null;
    }
}

try {
    main($argv);
} catch (Throwable $error) {
    // Intentionally omit exception details: drivers can include connection data or SQL values.
    fwrite(STDERR, "Admin copy did not complete. No credentials or account fields were printed. Review the Preview control-plane token, project metadata, and safe preflight conditions.\n");
    exit(1);
}
