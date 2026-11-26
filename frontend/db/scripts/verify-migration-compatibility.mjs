import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, extname, resolve } from 'node:path'

// Static source-consistency check only. It never connects to MariaDB/PostgreSQL.
const here = dirname(fileURLToPath(import.meta.url))
const project = resolve(here, '../../..')
const [runner, freshMaria, phpApi, phpSecurity, pgSql, manifestText, authTs, businessTs, emailWorkerTs] = await Promise.all([
  readFile(resolve(project, 'backend/migrate.php'), 'utf8'),
  readFile(resolve(project, 'backend/migrations/003_auth_sessions_and_login_limits.sql'), 'utf8'),
  readFile(resolve(project, 'backend/api.php'), 'utf8'),
  readFile(resolve(project, 'backend/security.php'), 'utf8'),
  readFile(resolve(project, 'frontend/db/migrations/0001_initial_schema.sql'), 'utf8'),
  readFile(resolve(project, 'frontend/db/schema-manifest.json'), 'utf8'),
  readFile(resolve(project, 'frontend/api/_lib/auth-service.ts'), 'utf8'),
  readFile(resolve(project, 'frontend/api/_lib/business-service.ts'), 'utf8'),
  readFile(resolve(project, 'frontend/api/_lib/email-worker.ts'), 'utf8'),
])

const manifest = JSON.parse(manifestText)
const checks = []
const failures = []
function assert(ok, label) { (ok ? checks : failures).push(label) }

const sessionTable = freshMaria.match(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+api_sessions\s*\(([\s\S]*?)\)\s*ENGINE=/i)?.[1] ?? ''
const mysqlColumns = [...sessionTable.matchAll(/^\s*([a-z_]+)\s+/gim)].map(match => match[1])
assert(['user_id', 'token_hash', 'expires_at', 'created_at'].every(column => mysqlColumns.includes(column)), 'MariaDB fresh-install session migration declares all runtime-required columns')
assert(/token_hash\s+CHAR\(64\)\s+NOT\s+NULL\s+PRIMARY\s+KEY/i.test(sessionTable), 'MariaDB fresh-install sessions use the unique token digest as their key')
assert(!/^\s*id\s+/im.test(sessionTable), 'MariaDB migration 003 has no surrogate id; the runtime must not require it')

const phpSessionCode = `${phpApi}\n${phpSecurity}`
assert(/INSERT\s+INTO\s+api_sessions\s*\(user_id,\s*token_hash,\s*expires_at\)/i.test(phpSessionCode), 'PHP session creation uses only shared session fields')
assert(/SELECT\s+user_id\s+FROM\s+api_sessions\s+WHERE\s+token_hash\s*=\s*\?/i.test(phpSessionCode), 'PHP session validation uses shared token and owner fields')
assert(!/api_sessions\s*\.\s*id|api_sessions\s+\w+[^;\n]*\b(?:SELECT|RETURNING)\s+\w+\.id/i.test(phpSessionCode), 'PHP session lifecycle does not depend on a surrogate id')

const pgSession = pgSql.match(/CREATE\s+TABLE\s+"api_sessions"\s*\(([\s\S]*?)\n\);/i)?.[1] ?? ''
assert(['id', 'user_id', 'token_hash', 'expires_at', 'created_at'].every(column => manifest.tables.api_sessions?.includes(column)), 'PostgreSQL draft preserves the captured snapshot column set')
assert(/CONSTRAINT\s+"api_sessions_pkey"\s+PRIMARY\s+KEY\s*\("id"\)/i.test(pgSession), 'PostgreSQL draft retains the captured surrogate primary key')
assert(/CREATE\s+UNIQUE\s+INDEX\s+"uq_api_sessions_token_hash"\s+ON\s+"api_sessions"\s*\(lower\("token_hash"\)\)/i.test(pgSql), 'PostgreSQL draft keeps token hashes unique for runtime lookup')

const nodeSql = `${authTs}\n${businessTs}`
assert(!/DELETE\s+FROM\s+api_sessions\s+s[^`]*?RETURNING\s+s\.id/i.test(nodeSql), 'Node session revocation does not require the optional surrogate id')
assert(/DELETE\s+FROM\s+api_sessions\s+s[^`]*?RETURNING\s+s\.token_hash/i.test(nodeSql), 'Node session revocation returns the universally present token digest')

const order = runner.indexOf('sort($files, SORT_STRING)')
const exec = runner.indexOf('$pdo->exec($sql)')
const record = runner.indexOf("INSERT INTO schema_migrations(version)")
assert(order >= 0, 'PHP migration runner explicitly sorts migration filenames')
assert(exec >= 0 && record > exec, 'PHP runner records a migration only after execution returns successfully')
assert(runner.includes('Migration failed or was not recorded:'), 'PHP runner reports partial-DDL/retry risk explicitly')
assert(/file_get_contents\(\$file\)[\s\S]*?is_string\(\$sql\)/.test(runner), 'PHP runner rejects empty or unreadable migration files')

const activeEmailSql = `${authTs}\n${emailWorkerTs}`
assert(/api_email_tokens/.test(activeEmailSql), 'Active Node verification/reset flow continues to use api_email_tokens')
assert(/expires_at/.test(activeEmailSql), 'Active token expiration checks and updates remain in the Node auth/worker flow')
assert(!/CREATE\s+TRIGGER\s+[^;]*ON\s+"api_email_tokens"/i.test(pgSql), 'PostgreSQL migration does not add automatic expiry triggers to api_email_tokens')

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = resolve(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return ['.ts', '.tsx', '.js', '.jsx'].includes(extname(entry.name)) ? [path] : []
  }))
  return nested.flat()
}

const runtimePaths = [
  ...await sourceFiles(resolve(project, 'frontend/api')),
  ...await sourceFiles(resolve(project, 'frontend/src')),
]
const runtimeText = (await Promise.all(runtimePaths.map((path) => readFile(path, 'utf8')))).join('\n')
assert(!/\b(?:email_verifications|password_resets)\b/i.test(runtimeText), 'Legacy email_verifications/password_resets tables are unused by active Node API and frontend source')

if (failures.length) {
  console.error('FAIL: migration/session source compatibility')
  for (const failure of failures) console.error(` - ${failure}`)
  process.exitCode = 1
} else {
  console.log(`PASS: ${checks.length} migration/session compatibility checks.`)
  console.log('NOTE: Static file checks only; they do not connect to a database or prove SQL execution.')
}
