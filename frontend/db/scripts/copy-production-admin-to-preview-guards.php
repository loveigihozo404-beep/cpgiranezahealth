<?php
declare(strict_types=1);

/** Pure validation helpers for the one-admin copy script; safe to include in offline tests. */

const CPGH_EXPECTED_NEON_PROJECT_NAME = 'cpgiranezahealth-preview';
const CPGH_EXPECTED_NEON_BRANCH_NAME = 'cpgh-preview-f2cc5fe';
const CPGH_EXPECTED_NEON_BRANCH_ID = 'br-dark-frost-bd6hesm5';
const CPGH_EXPECTED_SOURCE_DATABASE = 'giranezahealth';
const CPGH_EXPECTED_SOURCE_TABLE = 'health';
const CPGH_EXPECTED_PREVIEW_DATABASE = 'giranezahealth_preview';
const CPGH_EXPECTED_PREVIEW_ROLE = 'neondb_owner';
const CPGH_EXPECTED_PREVIEW_HOST = 'ep-shy-brook-bds4t3lb-pooler.c-8.us-east-2.aws.neon.tech';
const CPGH_EXPECTED_PREVIEW_PORT = 5432;

function cpghParsePreviewDatabaseUrl(string $url): array
{
    if ($url === '' || preg_match('/[\x00-\x20\x7f]/', $url)) {
        throw new RuntimeException('Preview database URL is missing or malformed.');
    }
    $parts = parse_url($url);
    if (!is_array($parts)
        || !in_array(strtolower((string)($parts['scheme'] ?? '')), ['postgres', 'postgresql'], true)
        || !isset($parts['host'], $parts['user'], $parts['pass'], $parts['path'])) {
        throw new RuntimeException('Preview database URL is missing required connection fields.');
    }
    if (isset($parts['fragment'])) throw new RuntimeException('Preview database URL contains an unsupported fragment.');

    $host = strtolower((string)$parts['host']);
    // Neon PostgreSQL's standard port is 5432. The approved-target check below
    // still rejects every explicitly supplied port other than 5432.
    $port = isset($parts['port']) ? (int)$parts['port'] : CPGH_EXPECTED_PREVIEW_PORT;
    $database = rawurldecode(ltrim((string)$parts['path'], '/'));
    $username = rawurldecode((string)$parts['user']);
    $password = rawurldecode((string)$parts['pass']);
    if ($host !== CPGH_EXPECTED_PREVIEW_HOST || $port !== CPGH_EXPECTED_PREVIEW_PORT
        || $database !== CPGH_EXPECTED_PREVIEW_DATABASE || $username !== CPGH_EXPECTED_PREVIEW_ROLE
        || $password === '' || preg_match('/[\x00-\x1f\x7f]/', $password)) {
        throw new RuntimeException('Preview database URL does not match the approved target.');
    }

    $sslModes = [];
    foreach (explode('&', (string)($parts['query'] ?? '')) as $pair) {
        if ($pair === '') continue;
        [$key, $value] = array_pad(explode('=', $pair, 2), 2, '');
        if (strtolower(rawurldecode($key)) === 'sslmode') $sslModes[] = rawurldecode($value);
    }
    if (count($sslModes) > 1 || (count($sslModes) === 1 && $sslModes[0] !== 'verify-full')) {
        throw new RuntimeException('Preview database URL may only specify sslmode=verify-full.');
    }

    return [
        'host' => $host,
        'port' => $port,
        'database' => $database,
        'username' => $username,
        'password' => $password,
        // The connection code always sets verify-full independently of URL query parameters.
        'sslmode' => 'verify-full',
    ];
}

/** Select exactly one URL that parses to the fixed Preview identity; never expose candidates. */
function cpghSelectPreviewDatabaseUrl(array $urls): array
{
    $matches = [];
    foreach ($urls as $url) {
        if (!is_string($url)) continue;
        try {
            $config = cpghParsePreviewDatabaseUrl($url);
        } catch (Throwable) {
            continue;
        }
        if ($config['host'] === CPGH_EXPECTED_PREVIEW_HOST
            && $config['database'] === CPGH_EXPECTED_PREVIEW_DATABASE
            && $config['username'] === CPGH_EXPECTED_PREVIEW_ROLE
            && $config['port'] === CPGH_EXPECTED_PREVIEW_PORT) {
            $matches[] = $config;
        }
    }
    if (count($matches) !== 1) {
        throw new RuntimeException('Exactly one valid Preview database URL must match the approved target.');
    }
    return $matches[0];
}

function cpghReadOnlyGrantSet(array $grants): bool
{
    if ($grants === []) return false;
    $database = preg_quote(CPGH_EXPECTED_SOURCE_DATABASE, '/');
    $table = preg_quote(CPGH_EXPECTED_SOURCE_TABLE, '/');
    foreach ($grants as $grant) {
        $grant = trim((string)$grant);
        if (stripos($grant, 'WITH GRANT OPTION') !== false) return false;
        if (preg_match('/^GRANT\s+USAGE\s+ON\s+\*\.\*\s+TO\s+.+$/i', $grant)) continue;
        if (preg_match('/^GRANT\s+SELECT\s+ON\s+`?' . $database . '`?\.`?' . $table . '`?\s+TO\s+.+$/i', $grant)) continue;
        return false;
    }
    return true;
}

function cpghVerifyNeonMetadata(
    array $projects,
    array $branches,
    array $endpoints,
    array $databases,
    array $roles,
    string $connectedHost,
    string $connectedDatabase,
    string $connectedRole,
): string {
    $matches = array_values(array_filter($projects, static fn($p) => is_array($p)
        && ($p['name'] ?? null) === CPGH_EXPECTED_NEON_PROJECT_NAME
        && is_string($p['id'] ?? null) && $p['id'] !== ''));
    if (count($matches) !== 1) throw new RuntimeException('Neon project name is missing or ambiguous.');
    $projectId = $matches[0]['id'];

    $branches = array_values(array_filter($branches, static fn($b) => is_array($b)
        && ($b['id'] ?? null) === CPGH_EXPECTED_NEON_BRANCH_ID
        && ($b['name'] ?? null) === CPGH_EXPECTED_NEON_BRANCH_NAME
        && ($b['project_id'] ?? null) === $projectId
        && strtolower((string)($b['current_state'] ?? '')) === 'ready'));
    if (count($branches) !== 1) throw new RuntimeException('Expected Neon Preview branch is missing, ambiguous, or not ready.');

    $expectedDatabase = CPGH_EXPECTED_PREVIEW_DATABASE;
    $expectedRole = CPGH_EXPECTED_PREVIEW_ROLE;
    if ($connectedDatabase !== $expectedDatabase || $connectedRole !== $expectedRole) {
        throw new RuntimeException('Connected Preview database or role does not match the approved target.');
    }
    if (count(array_filter($databases, static fn($d) => is_array($d) && ($d['name'] ?? null) === $expectedDatabase)) !== 1
        || count(array_filter($roles, static fn($r) => is_array($r) && ($r['name'] ?? null) === $expectedRole)) !== 1) {
        throw new RuntimeException('Expected Preview database or role is missing or ambiguous in Neon metadata.');
    }

    $matchingEndpoints = array_values(array_filter($endpoints, static fn($e) => is_array($e)
        && is_string($e['host'] ?? null)
        && strtolower($e['host']) === strtolower($connectedHost)
        && strtolower((string)($e['type'] ?? '')) === 'read_write'
        && (!isset($e['project_id']) || $e['project_id'] === $projectId)
        && (!isset($e['branch_id']) || $e['branch_id'] === CPGH_EXPECTED_NEON_BRANCH_ID)));
    if (count($matchingEndpoints) !== 1) throw new RuntimeException('PostgreSQL host does not uniquely match the verified Neon Preview endpoint.');
    return $projectId;
}

function cpghRequireFullUniqueEmailIndex(array $indexRows): void
{
    $matches = [];
    foreach ($indexRows as $row) {
        if (!is_array($row)) continue;
        $bool = static fn($value): bool => in_array($value, [true, 1, '1', 't', 'true'], true);
        if (!$bool($row['is_unique'] ?? false) || !$bool($row['is_valid'] ?? false)
            || !$bool($row['is_ready'] ?? false) || !$bool($row['is_live'] ?? false)
            || !$bool($row['is_non_partial'] ?? false)) continue;
        if (strtolower((string)($row['access_method'] ?? '')) !== 'btree'
            || (int)($row['key_attributes'] ?? 0) !== 1 || (int)($row['total_attributes'] ?? 0) !== 1) continue;
        $expr = strtolower((string)($row['key_expression'] ?? ''));
        $expr = preg_replace('/["\\s]/', '', $expr) ?? '';
        while (strlen($expr) > 2 && $expr[0] === '(' && $expr[strlen($expr) - 1] === ')') {
            $expr = substr($expr, 1, -1);
        }
        if ($expr === 'lower(email)') $matches[] = $row;
    }
    if (count($matches) !== 1) throw new RuntimeException('A unique, valid, ready, non-partial lower(email) index was not verified unambiguously.');
}

function cpghApplyOutcomeMessage(string $state, bool $sourceCleanupFailed): string
{
    if ($state === 'committed' && $sourceCleanupFailed) {
        return 'Preview copy committed successfully, but Production read-only cleanup failed. Do not rerun; inspect Preview before any further action.';
    }
    if ($state === 'commit_attempted') {
        return 'Preview commit outcome is unknown. Do not rerun; inspect Preview before any further action.';
    }
    if ($state === 'committed') return 'Preview copy committed successfully.';
    return 'Admin copy did not commit. No credentials or account fields were printed.';
}
