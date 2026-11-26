import { createInterface, emitKeypressEvents } from 'node:readline'
import { Pool } from 'pg'
import bcrypt from 'bcryptjs'
import { validateEmail, validateNewPassword } from '../api/_lib/validation.ts'
import { assertPreviewAdminTarget } from './preview-admin-guard.ts'

function required(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Required Preview setting is missing: ${name}.`)
  return value
}

function ask(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  return new Promise((resolve) => terminal.question(question, (answer) => {
    terminal.close()
    resolve(answer.trim())
  }))
}

async function askSecret(question: string): Promise<string> {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
    throw new Error('Run this tool in an interactive terminal so password input is hidden.')
  }
  emitKeypressEvents(process.stdin)
  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdout.write(question)
  return new Promise((resolve, reject) => {
    let value = ''
    const cleanup = () => {
      process.stdin.off('keypress', onKeypress)
      process.stdin.setRawMode(false)
      process.stdin.pause()
      process.stdout.write('\n')
    }
    const onKeypress = (character: string, key: { name?: string; ctrl?: boolean }) => {
      if (key.ctrl && key.name === 'c') {
        cleanup()
        reject(new Error('Cancelled.'))
      } else if (key.name === 'return' || key.name === 'enter') {
        cleanup()
        resolve(value)
      } else if (key.name === 'backspace') {
        value = value.slice(0, -1)
      } else if (!key.ctrl && character && character >= ' ') {
        value += character
      }
    }
    process.stdin.on('keypress', onKeypress)
  })
}

async function main(): Promise<void> {
  const connectionString = required('DATABASE_URL')
  let parsed: URL
  try { parsed = new URL(connectionString) } catch { throw new Error('DATABASE_URL is not a valid PostgreSQL URL.') }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.password) {
    throw new Error('DATABASE_URL must be an authenticated PostgreSQL URL.')
  }
  const confirmation = required('CPGH_PREVIEW_ADMIN_BOOTSTRAP')
  const expectedHost = required('CPGH_PREVIEW_DATABASE_HOST')
  const expectedDatabase = required('CPGH_PREVIEW_DATABASE_NAME')
  const expectedRole = required('CPGH_PREVIEW_DATABASE_USER')
  if (confirmation !== 'I_CONFIRM_PREVIEW_ONLY') throw new Error('Preview-only confirmation did not match.')

  const pool = new Pool({ connectionString, ssl: { rejectUnauthorized: true }, max: 1, connectionTimeoutMillis: 10_000 })
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT pg_advisory_xact_lock(hashtext('cpgh-preview-admin-bootstrap-v1'))")
    const identity = await client.query<{
      database_name: string
      database_role: string
      is_superuser: boolean
      migration_ready: boolean
    }>(
      `SELECT current_database() AS database_name,
              current_user AS database_role,
              (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
              EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0001_initial_schema') AS migration_ready`,
    )
    const row = identity.rows[0]
    if (!row) throw new Error('Preview database identity could not be verified.')
    assertPreviewAdminTarget({
      vercelEnvironment: process.env.VERCEL_ENV,
      hostname: parsed.hostname,
      database: row.database_name,
      role: row.database_role,
      expectedHost,
      expectedDatabase,
      expectedRole,
      confirmation,
    })
    if (row.is_superuser) throw new Error('Use a restricted Preview role, not a database superuser.')
    if (!row.migration_ready) throw new Error('The expected PostgreSQL schema migration is not present.')

    const existing = await client.query<{ admin_count: number }>(
      `SELECT count(*)::int AS admin_count FROM public.health WHERE lower(role) = 'admin'`,
    )
    if (existing.rows[0]?.admin_count !== 0) throw new Error('An Admin already exists; this setup will not change accounts.')

    const firstName = (await ask('Synthetic Admin first name: ')).slice(0, 100)
    const lastName = (await ask('Synthetic Admin last name: ')).slice(0, 100)
    const email = validateEmail(await ask('Synthetic Admin email (must end in @example.invalid): '))
    if (!firstName || !lastName || !email.endsWith('@example.invalid')) {
      throw new Error('Use non-empty names and a synthetic @example.invalid email address.')
    }
    const password = validateNewPassword(await askSecret('New Preview-only password (input hidden): '))
    const repeatedPassword = await askSecret('Repeat Preview-only password (input hidden): ')
    if (password !== repeatedPassword) throw new Error('The password entries did not match.')
    const passwordHash = await bcrypt.hash(password, 12)

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO public.health (first_name, last_name, email, password_hash, role, email_verified, name, status)
       VALUES ($1, $2, $3, $4, 'admin', 1, $5, 'ACTIVE')
       RETURNING id::text AS id`,
      [firstName, lastName, email, passwordHash, `${firstName} ${lastName}`.slice(0, 160)],
    )
    if (!inserted.rows[0]) throw new Error('Synthetic Preview Admin was not created.')
    await client.query('COMMIT')
    process.stdout.write('Synthetic Preview Admin created. No password or hash was displayed.\n')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    if (error instanceof Error && !('code' in error)) throw error
    throw new Error('Preview Admin setup failed; database details and credentials were not printed.')
  } finally {
    client.release()
    await pool.end()
  }
}

main().catch((error: unknown) => {
  void error
  process.stderr.write('Preview Admin setup did not complete. Check the Preview-only configuration; no database credentials were printed.\n')
  process.exitCode = 1
})
