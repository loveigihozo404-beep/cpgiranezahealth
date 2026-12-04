import assert from 'node:assert/strict'
import test from 'node:test'
import { LocalPgBridge } from '../api/_lib/local-pg-bridge.ts'

test('local PostgreSQL bridge refuses remote and real application databases', () => {
  assert.throws(() => new LocalPgBridge({
    CPGH_LOCAL_PG_DSN: 'pgsql:host=db.example;port=5432;dbname=cpgh_test_one',
    CPGH_LOCAL_PG_USER: 'test', CPGH_LOCAL_PG_PASSWORD: 'synthetic-only',
  } as NodeJS.ProcessEnv), /loopback isolated test databases/)
  assert.throws(() => new LocalPgBridge({
    CPGH_LOCAL_PG_DSN: 'pgsql:host=localhost;port=5432;dbname=giranezahealth',
    CPGH_LOCAL_PG_USER: 'test', CPGH_LOCAL_PG_PASSWORD: 'synthetic-only',
  } as NodeJS.ProcessEnv), /loopback isolated test databases/)
})
