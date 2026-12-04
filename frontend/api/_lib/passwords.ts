import bcrypt from 'bcryptjs'
import { validateNewPassword } from './validation.ts'

export type PasswordVerification =
  | { supported: true; valid: boolean; needsRehash: boolean }
  | { supported: false; valid: false; needsRehash: false }

const BCRYPT_HASH = /^\$2([aby])\$(0[4-9]|1[0-6])\$[./A-Za-z0-9]{53}$/
const CURRENT_BCRYPT_COST = 12

export async function hashPassword(passwordInput: unknown): Promise<string> {
  const password = validateNewPassword(passwordInput)
  return bcrypt.hash(password, CURRENT_BCRYPT_COST)
}

export async function verifyPassword(password: string, storedHash: unknown): Promise<PasswordVerification> {
  if (typeof storedHash !== 'string') return { supported: false, valid: false, needsRehash: false }
  const match = BCRYPT_HASH.exec(storedHash)
  if (!match) return { supported: false, valid: false, needsRehash: false }
  const normalizedHash = storedHash.startsWith('$2y$') ? `$2b$${storedHash.slice(4)}` : storedHash
  try {
    const valid = await bcrypt.compare(password, normalizedHash)
    const cost = Number(match[2])
    return { supported: true, valid, needsRehash: valid && cost < CURRENT_BCRYPT_COST }
  } catch {
    return { supported: true, valid: false, needsRehash: false }
  }
}
