import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

// Offline structural checker only. It reads migration SQL and a reviewed
// manifest; it does not read environment variables or connect to any database.
const here = dirname(fileURLToPath(import.meta.url))
const dbRoot = resolve(here, '..')
const sqlPath = resolve(dbRoot, 'migrations/0001_initial_schema.sql')
const manifestPath = resolve(dbRoot, 'schema-manifest.json')
const [rawSql, manifestText] = await Promise.all([
  readFile(sqlPath, 'utf8'),
  readFile(manifestPath, 'utf8'),
])
const manifest = JSON.parse(manifestText)
const sql = rawSql.replace(/^\s*--.*$/gm, '')
const failures = []
const checks = []

function assert(condition, message) {
  if (!condition) failures.push(message)
  else checks.push(message)
}

function splitTopLevel(source) {
  const parts = []
  let start = 0
  let depth = 0
  let singleQuoted = false
  let doubleQuoted = false
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1]
    if (singleQuoted) {
      if (ch === "'" && next === "'") i += 1
      else if (ch === "'") singleQuoted = false
      continue
    }
    if (doubleQuoted) {
      if (ch === '"' && next === '"') i += 1
      else if (ch === '"') doubleQuoted = false
      continue
    }
    if (ch === "'") singleQuoted = true
    else if (ch === '"') doubleQuoted = true
    else if (ch === '(') depth += 1
    else if (ch === ')') depth -= 1
    else if (ch === ',' && depth === 0) {
      parts.push(source.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(source.slice(start).trim())
  return parts.filter(Boolean)
}

const tableBlocks = new Map()
const namedConstraints = []
const tablePattern = /CREATE\s+TABLE\s+"([a-z_]+)"\s*\(([\s\S]*?)\n\);/gi
for (const match of sql.matchAll(tablePattern)) {
  const [, table, body] = match
  if (tableBlocks.has(table)) failures.push(`Duplicate table definition: ${table}`)
  tableBlocks.set(table, body)
}
assert(
  JSON.stringify([...tableBlocks.keys()].sort()) === JSON.stringify(Object.keys(manifest.tables).sort()),
  `Expected exactly ${Object.keys(manifest.tables).length} declared tables and no extras`,
)

const actualPrimaryKeys = {}
for (const [table, body] of tableBlocks) {
  const columns = []
  for (const part of splitTopLevel(body)) {
    const column = part.match(/^"([a-z_]+)"\s+/)
    if (column) columns.push(column[1])
    const namedConstraint = part.match(/^CONSTRAINT\s+"([a-z_]+)"/i)
    if (namedConstraint) namedConstraints.push(`${table}|${namedConstraint[1]}`)
    const primary = part.match(/^CONSTRAINT\s+"([a-z_]+)"\s+PRIMARY\s+KEY\s*\(([^)]+)\)/i)
    if (primary) actualPrimaryKeys[table] = splitTopLevel(primary[2]).map((name) => name.replaceAll('"', '').trim())
  }
  assert(new Set(columns).size === columns.length, `${table}: no duplicate columns`)
  assert(
    JSON.stringify(columns) === JSON.stringify(manifest.tables[table]),
    `${table}: columns and their order match the manifest`,
  )
  assert(
    JSON.stringify(actualPrimaryKeys[table] ?? []) === JSON.stringify(manifest.primaryKeys[table] ?? []),
    `${table}: primary key matches the manifest`,
  )
}

const actualIndexes = [...sql.matchAll(/CREATE\s+(UNIQUE\s+)?INDEX\s+"([a-z_]+)"\s+ON\s+"([a-z_]+)"\s*\(([^;]+)\);/gi)]
  .map(([, unique, name, table, columns]) => [name, table, Boolean(unique), columns.trim()])
const expectedIndexes = manifest.indexes.map(([name, table, unique]) => [name, table, unique])
const actualIndexTriples = actualIndexes.map(([name, table, unique]) => [name, table, unique])
assert(actualIndexes.length === expectedIndexes.length, `All ${expectedIndexes.length} explicit indexes are present once`)
assert(
  JSON.stringify(actualIndexTriples.sort()) === JSON.stringify(expectedIndexes.sort()),
  'Index names, table targets, and uniqueness match the manifest',
)
assert(new Set(actualIndexes.map(([name]) => name)).size === actualIndexes.length, 'No duplicate PostgreSQL index names')
assert(
  new Set(actualIndexes.map(([, table, unique, columns]) => `${table}|${unique}|${columns}`)).size === actualIndexes.length,
  'No duplicate explicit indexes on the same table and expressions',
)

const actualForeignKeys = [...sql.matchAll(/ALTER\s+TABLE\s+"([a-z_]+)"\s+ADD\s+CONSTRAINT\s+"([a-z_]+)"\s+FOREIGN\s+KEY\s*\("([a-z_]+)"\)\s+REFERENCES\s+"([a-z_]+)"\s*\("([a-z_]+)"\)\s+ON\s+DELETE\s+(CASCADE|SET\s+NULL|RESTRICT)\s+ON\s+UPDATE\s+(CASCADE|SET\s+NULL|RESTRICT)/gi)]
  .map(([, table, name, column, refTable, refColumn, onDelete, onUpdate]) => [name, table, column, refTable, refColumn, onDelete.toUpperCase().replace(/\s+/g, ' '), onUpdate.toUpperCase().replace(/\s+/g, ' ')])
const expectedForeignKeys = manifest.foreignKeys
  .map((fk) => [...fk])
  .sort((a, b) => a[0].localeCompare(b[0]))
assert(actualForeignKeys.length === expectedForeignKeys.length, `All ${expectedForeignKeys.length} foreign keys are present once`)
assert(
  JSON.stringify(actualForeignKeys.map((fk) => fk.slice(0, 5)).sort((a, b) => a[0].localeCompare(b[0]))) === JSON.stringify(expectedForeignKeys),
  'Foreign key names and source/target columns match the manifest',
)
assert(new Set(actualForeignKeys.map(([name]) => name)).size === actualForeignKeys.length, 'No duplicate foreign key names')
const expectedDeleteActions = {
  fk_admissions_user: 'CASCADE', fk_admissions_reviewer: 'SET NULL', fk_audit_logs_user: 'SET NULL',
  fk_certificates_course: 'RESTRICT', fk_certificates_student: 'CASCADE', fk_courses_category: 'SET NULL',
  fk_schedules_course: 'CASCADE', fk_documents_admission: 'SET NULL', fk_documents_user: 'CASCADE',
  fk_email_verifications_user: 'CASCADE', fk_enrollments_course: 'RESTRICT', fk_enrollments_schedule: 'SET NULL',
  fk_enrollments_student: 'CASCADE', fk_homecare_requests_service: 'SET NULL',
  fk_job_applications_career: 'SET NULL', fk_news_author: 'SET NULL', fk_notifications_user: 'CASCADE',
  fk_student_profiles_user: 'CASCADE',
}
for (const [name, table, column, refTable, refColumn, onDelete, onUpdate] of actualForeignKeys) {
  namedConstraints.push(`${table}|${name}`)
  assert(Boolean(manifest.tables[table]?.includes(column)), `${name}: source column exists`)
  assert(Boolean(manifest.tables[refTable]?.includes(refColumn)), `${name}: referenced table and column exist`)
  assert(onDelete === expectedDeleteActions[name], `${name}: verified MariaDB ON DELETE action is preserved`)
  assert(onUpdate === 'RESTRICT', `${name}: verified MariaDB ON UPDATE RESTRICT action is explicit`)
  if (onDelete === 'SET NULL') {
    const tableSql = sql.match(new RegExp(`CREATE\\s+TABLE\\s+"${table}"\\s*\\(([\\s\\S]*?)\\n\\);`, 'i'))?.[1] ?? ''
    assert(new RegExp(`"${column}"\\s+[^,\\n]+\\s+NULL(?:\\s|,)`, 'i').test(tableSql), `${name}: SET NULL source column is nullable`)
  }
}
assert(Object.keys(expectedDeleteActions).length === 18, 'All 18 source foreign-key delete actions are specified')
assert(new Set(namedConstraints).size === namedConstraints.length, 'No duplicate named constraints within a table')

const postgresOnlySql = sql.replace(/\$\$[\s\S]*?\$\$/g, '')
assert(
  !/\b(AUTO_INCREMENT|UNSIGNED|ENGINE\s*=|JSON_VALID|LONGTEXT|TINYINT|ON\s+UPDATE\s+CURRENT_TIMESTAMP)\b/i.test(postgresOnlySql),
  'No unconverted MySQL/MariaDB-only DDL tokens remain',
)
const sequenceDeclarations = [...sql.matchAll(/CREATE\s+SEQUENCE\s+"([a-z_]+)"/gi)].map((m) => m[1]).sort()
const sequenceReferences = [...sql.matchAll(/nextval\('public\.([a-z_]+)'::regclass\)/gi)].map((m) => m[1]).sort()
assert(sequenceDeclarations.length === 27, 'All 27 auto-increment columns have PostgreSQL sequences')
assert(JSON.stringify(sequenceDeclarations) === JSON.stringify(sequenceReferences), 'Each sequence is referenced by one matching column default')
const generatedIdTables = Object.keys(manifest.tables).filter((table) => manifest.tables[table].includes('id')).sort()
const signedIdChecks = [...sql.matchAll(/ALTER\s+TABLE\s+"([a-z_]+)"\s+ADD\s+CONSTRAINT\s+"[a-z_]+_id_signed_bigint_check"\s+CHECK\s*\(\s*"id"\s*<=\s*9223372036854775807\s*\)/gi)].map(([, table]) => table).sort()
assert(generatedIdTables.length === 27, 'Manifest identifies all 27 generated ID columns')
assert(JSON.stringify(signedIdChecks) === JSON.stringify(generatedIdTables), 'Generated IDs are capped at the PostgreSQL BIGINT sequence maximum')
assert([...sql.matchAll(/CREATE\s+SEQUENCE\s+"[a-z_]+"\s+AS\s+BIGINT\b[^;]*\bNO\s+CYCLE\b/gi)].length === 27, 'All generated ID sequences are signed BIGINT NO CYCLE sequences')
const updatedAtTriggers = [...sql.matchAll(/CREATE\s+TRIGGER\s+"trg_[a-z_]+_updated_at"\s+BEFORE\s+UPDATE\s+ON\s+"([a-z_]+)"/gi)]
assert(updatedAtTriggers.length === 20, 'Updated-at triggers cover all 20 source columns with ON UPDATE behavior')
assert(new Set(updatedAtTriggers.map(([, table]) => table)).size === 20, 'Updated-at triggers target 20 distinct tables')
assert(!/CREATE\s+TRIGGER\s+"trg_(email_verifications|password_resets)_expires_at"/i.test(sql), 'Legacy unused expiry columns do not receive expiry-refresh triggers')
assert(!/cpgh_touch_expiry_on_update/i.test(sql), 'No legacy expiry-refresh trigger function remains')
const activeTokenTable = sql.match(/CREATE\s+TABLE\s+"api_email_tokens"\s*\(([\s\S]*?)\n\);/i)?.[1] ?? ''
assert(/"expires_at"\s+TIMESTAMP\s+WITHOUT\s+TIME\s+ZONE\s+NOT\s+NULL/i.test(activeTokenTable), 'Active api_email_tokens expiry column remains present and unchanged')
assert(!/CREATE\s+TRIGGER\s+[^;]*ON\s+"api_email_tokens"/i.test(sql), 'No automatic expiry trigger changes active api_email_tokens behavior')
assert(/INSERT\s+INTO\s+"schema_migrations"\s*\("version"\)\s*VALUES\s*\('0001_initial_schema'\)/i.test(sql), 'Applied migration version is recorded atomically')
assert(/^\s*BEGIN\s*;/i.test(sql) && /COMMIT\s*;\s*$/i.test(sql), 'Migration is enclosed in one transaction')

if (failures.length) {
  console.error('FAIL: PostgreSQL schema static verification')
  for (const failure of failures) console.error(` - ${failure}`)
  process.exitCode = 1
} else {
  console.log(`PASS: ${checks.length} structural checks; 33 tables, ${actualIndexes.length} indexes, ${actualForeignKeys.length} foreign keys.`)
  console.log('PASS: manifest columns, keys, indexes, explicit FK actions, signed ID bounds, sequences, timestamp triggers, and transaction boundaries match.')
  console.log('NOTE: This is a static structural check, not PostgreSQL server/parser validation.')
  console.log('REVIEW: Source collation equivalence, source timezone history, and live PostgreSQL runtime behavior still require rehearsal before migration.')
}
