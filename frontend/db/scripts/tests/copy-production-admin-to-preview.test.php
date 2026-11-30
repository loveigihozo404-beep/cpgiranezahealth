<?php
declare(strict_types=1);

require_once __DIR__ . '/../copy-production-admin-to-preview-guards.php';

function check(bool $condition, string $message): void
{
    if (!$condition) throw new RuntimeException($message);
}

function rejects(callable $work): bool
{
    try { $work(); return false; } catch (RuntimeException) { return true; }
}

$projectId = 'offline-fixture-project-id';
$host = 'ep-offline-preview.c-2.us-east-2.aws.neon.tech';
$projects = [['id' => $projectId, 'name' => CPGH_EXPECTED_NEON_PROJECT_NAME]];
$branches = [[
    'id' => CPGH_EXPECTED_NEON_BRANCH_ID,
    'name' => CPGH_EXPECTED_NEON_BRANCH_NAME,
    'project_id' => $projectId,
    'current_state' => 'ready',
]];
$endpoints = [[
    'host' => $host,
    'type' => 'read_write',
    'project_id' => $projectId,
    'branch_id' => CPGH_EXPECTED_NEON_BRANCH_ID,
]];
$databases = [['name' => CPGH_EXPECTED_PREVIEW_DATABASE]];
$roles = [['name' => CPGH_EXPECTED_PREVIEW_ROLE]];

$fixtureUrl = 'postgresql://neondb_owner:offline-fixture-not-a-real-secret@'
    . CPGH_EXPECTED_PREVIEW_HOST . ':' . CPGH_EXPECTED_PREVIEW_PORT . '/'
    . CPGH_EXPECTED_PREVIEW_DATABASE . '?sslmode=verify-full&channel_binding=require';
$parsed = cpghParsePreviewDatabaseUrl($fixtureUrl);
check($parsed['host'] === CPGH_EXPECTED_PREVIEW_HOST && $parsed['port'] === CPGH_EXPECTED_PREVIEW_PORT, 'Correct Preview host/port fixture was rejected.');
check($parsed['database'] === CPGH_EXPECTED_PREVIEW_DATABASE && $parsed['username'] === CPGH_EXPECTED_PREVIEW_ROLE, 'Correct Preview database/role fixture was rejected.');
check($parsed['password'] === 'offline-fixture-not-a-real-secret' && $parsed['sslmode'] === 'verify-full', 'Fixture password decoding or enforced SSL parsing failed.');
$implicitDefaultsUrl = 'postgresql://neondb_owner:offline-fixture-not-a-real-secret@'
    . CPGH_EXPECTED_PREVIEW_HOST . '/' . CPGH_EXPECTED_PREVIEW_DATABASE;
$implicitDefaults = cpghParsePreviewDatabaseUrl($implicitDefaultsUrl);
check($implicitDefaults['port'] === 5432 && $implicitDefaults['sslmode'] === 'verify-full', 'Omitted port/SSL settings must resolve to the approved secure connection defaults.');
$explicitVerifyFull = cpghParsePreviewDatabaseUrl($implicitDefaultsUrl . '?sslmode=verify-full');
check($explicitVerifyFull['port'] === 5432 && $explicitVerifyFull['sslmode'] === 'verify-full', 'Explicit verify-full fixture must be accepted.');
check(rejects(fn() => cpghParsePreviewDatabaseUrl(str_replace(CPGH_EXPECTED_PREVIEW_HOST, 'ep-wrong.neon.tech', $fixtureUrl))), 'Mismatched host must be rejected.');
check(rejects(fn() => cpghParsePreviewDatabaseUrl(str_replace(':5432/', ':5433/', $fixtureUrl))), 'Mismatched port must be rejected.');
check(rejects(fn() => cpghParsePreviewDatabaseUrl(str_replace('@' . CPGH_EXPECTED_PREVIEW_HOST . '/', '@' . CPGH_EXPECTED_PREVIEW_HOST . ':5433/', $implicitDefaultsUrl))), 'Unexpected explicit port must be rejected.');
check(rejects(fn() => cpghParsePreviewDatabaseUrl(str_replace(CPGH_EXPECTED_PREVIEW_DATABASE, 'neondb', $fixtureUrl))), 'Mismatched database must be rejected.');
check(rejects(fn() => cpghParsePreviewDatabaseUrl(str_replace(CPGH_EXPECTED_PREVIEW_ROLE, 'other_role', $fixtureUrl))), 'Mismatched role must be rejected.');
check(rejects(fn() => cpghParsePreviewDatabaseUrl(str_replace('sslmode=verify-full', 'sslmode=require', $fixtureUrl))), 'SSL mode weaker than verify-full must be rejected.');
check(rejects(fn() => cpghParsePreviewDatabaseUrl(str_replace('sslmode=verify-full', 'sslmode=verify-ca', $fixtureUrl))), 'verify-ca must be rejected in favor of verify-full.');
check(rejects(fn() => cpghParsePreviewDatabaseUrl(str_replace('sslmode=verify-full', 'sslmode=disable', $fixtureUrl))), 'Disabled SSL must be rejected.');
check(rejects(fn() => cpghParsePreviewDatabaseUrl($fixtureUrl . '&sslmode=verify-full')), 'Duplicate SSL modes must be rejected.');
check(rejects(fn() => cpghParsePreviewDatabaseUrl('not-a-postgres-url')), 'Malformed URLs must be rejected.');
check(cpghSelectPreviewDatabaseUrl([$implicitDefaultsUrl, 'not-a-postgres-url'])['host'] === CPGH_EXPECTED_PREVIEW_HOST, 'Exactly one matching URL among two entries must be selected.');
check(rejects(fn() => cpghSelectPreviewDatabaseUrl(['not-a-postgres-url', str_replace(CPGH_EXPECTED_PREVIEW_HOST, 'ep-wrong.neon.tech', $fixtureUrl)])), 'Zero matching URLs must be rejected.');
check(rejects(fn() => cpghSelectPreviewDatabaseUrl([$fixtureUrl, $implicitDefaultsUrl])), 'Two matching URLs must be rejected as ambiguous.');

check(cpghReadOnlyGrantSet(["GRANT USAGE ON *.* TO 'reader'", "GRANT SELECT ON `giranezahealth`.`health` TO 'reader'"]), 'The exact table-level source SELECT grant should pass.');
check(!cpghReadOnlyGrantSet(["GRANT SELECT ON `giranezahealth`.* TO 'reader'"]), 'Database-wide SELECT must be rejected when only health is required.');
check(!cpghReadOnlyGrantSet(["GRANT SELECT ON *.* TO 'reader'"]), 'Global SELECT must be rejected.');
check(!cpghReadOnlyGrantSet(["GRANT SELECT ON `other_database`.`health` TO 'reader'"]), 'SELECT on another database must be rejected.');
check(!cpghReadOnlyGrantSet(["GRANT SELECT ON `giranezahealth`.`health` TO 'reader' WITH GRANT OPTION"]), 'Grant option must be rejected.');
check(!cpghReadOnlyGrantSet(["GRANT SELECT, INSERT ON `giranezahealth`.`health` TO 'reader'"]), 'Source DML grants must be rejected.');
check(!cpghReadOnlyGrantSet(["GRANT app_readonly TO 'reader'"]), 'Unresolved role grants must be rejected.');
check(!cpghReadOnlyGrantSet([]), 'An empty grant list must fail closed.');

check(cpghVerifyNeonMetadata($projects, $branches, $endpoints, $databases, $roles, $host, CPGH_EXPECTED_PREVIEW_DATABASE, CPGH_EXPECTED_PREVIEW_ROLE) === $projectId, 'Expected Neon metadata fixture was rejected.');
check(rejects(fn() => cpghVerifyNeonMetadata([...$projects, $projects[0]], $branches, $endpoints, $databases, $roles, $host, CPGH_EXPECTED_PREVIEW_DATABASE, CPGH_EXPECTED_PREVIEW_ROLE)), 'Duplicate projects must be rejected.');
check(rejects(fn() => cpghVerifyNeonMetadata($projects, [...$branches, $branches[0]], $endpoints, $databases, $roles, $host, CPGH_EXPECTED_PREVIEW_DATABASE, CPGH_EXPECTED_PREVIEW_ROLE)), 'Ambiguous branches must be rejected.');
check(rejects(fn() => cpghVerifyNeonMetadata($projects, $branches, [['host' => 'ep-other.neon.tech', 'type' => 'read_write']], $databases, $roles, $host, CPGH_EXPECTED_PREVIEW_DATABASE, CPGH_EXPECTED_PREVIEW_ROLE)), 'Mismatched endpoint must be rejected.');
check(rejects(fn() => cpghVerifyNeonMetadata($projects, $branches, $endpoints, $databases, $roles, 'ep-other.neon.tech', CPGH_EXPECTED_PREVIEW_DATABASE, CPGH_EXPECTED_PREVIEW_ROLE)), 'Connected host mismatch must be rejected.');
check(rejects(fn() => cpghVerifyNeonMetadata($projects, [[...$branches[0], 'project_id' => 'different-project']], $endpoints, $databases, $roles, $host, CPGH_EXPECTED_PREVIEW_DATABASE, CPGH_EXPECTED_PREVIEW_ROLE)), 'Branch from another project must be rejected.');
check(rejects(fn() => cpghVerifyNeonMetadata($projects, $branches, $endpoints, $databases, $roles, $host, 'wrong_database', CPGH_EXPECTED_PREVIEW_ROLE)), 'Database mismatch must be rejected.');
check(rejects(fn() => cpghVerifyNeonMetadata($projects, $branches, $endpoints, $databases, $roles, $host, CPGH_EXPECTED_PREVIEW_DATABASE, 'wrong_role')), 'Role mismatch must be rejected.');
check(rejects(fn() => cpghVerifyNeonMetadata($projects, $branches, $endpoints, [['name' => 'other']], $roles, $host, CPGH_EXPECTED_PREVIEW_DATABASE, CPGH_EXPECTED_PREVIEW_ROLE)), 'Missing database metadata must be rejected.');
check(rejects(fn() => cpghVerifyNeonMetadata($projects, $branches, $endpoints, $databases, [['name' => 'other']], $host, CPGH_EXPECTED_PREVIEW_DATABASE, CPGH_EXPECTED_PREVIEW_ROLE)), 'Missing role metadata must be rejected.');

$goodIndex = [
    'is_unique' => true, 'is_valid' => true, 'is_ready' => true, 'is_live' => true,
    'is_non_partial' => true, 'key_attributes' => 1, 'total_attributes' => 1,
    'access_method' => 'btree', 'key_expression' => 'lower(email)',
];
cpghRequireFullUniqueEmailIndex([$goodIndex]);
check(rejects(fn() => cpghRequireFullUniqueEmailIndex([['indpred' => 'present'] + [...$goodIndex, 'is_non_partial' => false]])), 'Partial index must be rejected.');
check(rejects(fn() => cpghRequireFullUniqueEmailIndex([[...$goodIndex, 'is_valid' => false]])), 'Invalid index must be rejected.');
check(rejects(fn() => cpghRequireFullUniqueEmailIndex([[...$goodIndex, 'is_ready' => false]])), 'Not-ready index must be rejected.');
check(rejects(fn() => cpghRequireFullUniqueEmailIndex([[...$goodIndex, 'key_expression' => 'lower(email) WHERE active']])), 'Ambiguous expression must be rejected.');
check(rejects(fn() => cpghRequireFullUniqueEmailIndex([[...$goodIndex, 'total_attributes' => 2]])), 'Index with included attributes must be rejected.');
check(rejects(fn() => cpghRequireFullUniqueEmailIndex([$goodIndex, $goodIndex])), 'Multiple matching indexes must be rejected as ambiguous.');

check(str_contains(cpghApplyOutcomeMessage('committed', true), 'committed successfully') && str_contains(cpghApplyOutcomeMessage('committed', true), 'cleanup failed'), 'Post-commit cleanup failure must say the copy committed.');
check(str_contains(cpghApplyOutcomeMessage('commit_attempted', false), 'outcome is unknown'), 'Ambiguous commit must not be reported as a rollback.');
check(str_contains(cpghApplyOutcomeMessage('not_committed', false), 'did not commit'), 'Pre-commit failure should be reported as not committed.');

$script = file_get_contents(dirname(__DIR__) . '/copy-production-admin-to-preview.php');
check(is_string($script), 'Could not read the script for the static dry-run assertion.');
check(strpos($script, "if (PHP_SAPI !== 'cli')") !== false, 'The one-admin copy entry point must refuse non-CLI execution.');
$dryRunAt = strpos($script, 'if ($dryRun) {');
$insertAt = strpos($script, 'INSERT INTO public.health');
 $dryRunReturn = strpos($script, 'return;', $dryRunAt === false ? 0 : $dryRunAt);
check($dryRunAt !== false && $dryRunReturn !== false && $insertAt !== false && $dryRunReturn < $insertAt, 'The dry-run return must precede the only insert statement.');
$dryRunBlock = substr($script, $dryRunAt, $dryRunReturn + strlen('return;') - $dryRunAt);
check(str_contains($dryRunBlock, '$pg->rollBack()') && str_contains($dryRunBlock, '$mysql->rollBack()'), 'Dry-run must roll back both transactions before returning.');
check(!preg_match('/\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|nextval|setval)\b/i', $dryRunBlock), 'Dry-run block must not contain DML, DDL, or sequence operations.');
check(str_contains($script, "requiredEnv('NEON_API_KEY')"), 'Control-plane verification must require a securely supplied API key.');
check(str_contains($script, 'loadPreviewDatabaseConfig()') && str_contains($script, '.env.branch-preview.local'), 'The script must load the designated ignored Preview environment file.');
check(!str_contains($script, "requiredEnv('CPGH_PG_HOST')") && !str_contains($script, "requiredEnv('CPGH_PG_PASSWORD')"), 'PostgreSQL connection settings should come from the validated URL, not duplicate environment values.');
check(substr_count($script, 'INSERT INTO public.health') === 1, 'Only one explicit target account insert may exist.');

fwrite(STDOUT, "PASS: offline URL parsing, source grants, Neon identity, unique-index, dry-run, and commit-outcome tests. No network or database access performed.\n");
