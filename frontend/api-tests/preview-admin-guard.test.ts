import assert from 'node:assert/strict'
import test from 'node:test'
import { assertPreviewAdminTarget } from '../scripts/preview-admin-guard.ts'

const validTarget = {
  vercelEnvironment: 'preview',
  hostname: 'ep-preview-123.neon.tech',
  database: 'giranezahealth_preview',
  role: 'cpgh_preview_bootstrap',
  expectedHost: 'ep-preview-123.neon.tech',
  expectedDatabase: 'giranezahealth_preview',
  expectedRole: 'cpgh_preview_bootstrap',
  confirmation: 'I_CONFIRM_PREVIEW_ONLY',
}

test('Preview Admin bootstrap target accepts an exact Neon Preview identity', () => {
  assert.doesNotThrow(() => assertPreviewAdminTarget(validTarget))
})

test('Preview Admin bootstrap rejects Production Vercel environment', () => {
  assert.throws(() => assertPreviewAdminTarget({ ...validTarget, vercelEnvironment: 'production' }), /only for a Preview/)
})

test('Preview Admin bootstrap rejects an unmarked database name', () => {
  assert.throws(() => assertPreviewAdminTarget({ ...validTarget, database: 'giranezahealth' }), /must include/)
})

test('Preview Admin bootstrap rejects an unexpected Neon host or role', () => {
  assert.throws(() => assertPreviewAdminTarget({ ...validTarget, hostname: 'ep-other.neon.tech' }), /does not match/)
  assert.throws(() => assertPreviewAdminTarget({ ...validTarget, role: 'postgres' }), /does not match/)
})

test('Preview Admin bootstrap rejects missing explicit confirmation', () => {
  assert.throws(() => assertPreviewAdminTarget({ ...validTarget, confirmation: undefined }), /explicit Preview-only/)
})
