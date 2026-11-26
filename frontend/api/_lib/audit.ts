import type { Database } from './db.ts'

export interface AuditEntry {
  userId: string | null
  action: string
  targetType: string
  targetId?: string | null
}

export async function writeAuditLog(database: Database, entry: AuditEntry): Promise<void> {
  const action = entry.action.trim()
  const targetType = entry.targetType.trim()
  if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(action) || !/^[A-Za-z0-9_.:-]{1,120}$/.test(targetType)) {
    throw new TypeError('Invalid audit event metadata.')
  }
  const targetId = entry.targetId ?? null
  if (targetId !== null && !/^\d{1,20}$/.test(targetId)) throw new TypeError('Invalid audit target identifier.')
  await database.query(
    'INSERT INTO audit_logs (user_id, action, target_type, target_id, description) VALUES ($1, $2, $3, $4, $5)',
    [entry.userId, action, targetType, targetId, null],
  )
}
