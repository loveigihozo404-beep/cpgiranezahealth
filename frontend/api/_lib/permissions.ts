import { ApiError } from './errors.ts'
import type { AuthUser } from './auth.ts'

export type AppRole = AuthUser['role']

export function requireRole(user: AuthUser | null, allowedRoles: readonly AppRole[]): AuthUser {
  if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.')
  if (!allowedRoles.includes(user.role)) {
    throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to perform this action.')
  }
  return user
}

export function requireAdmin(user: AuthUser | null): AuthUser {
  return requireRole(user, ['ADMIN'])
}

export function requireStudent(user: AuthUser | null): AuthUser {
  return requireRole(user, ['STUDENT'])
}

export function requireOwnerOrAdmin(user: AuthUser | null, ownerId: string): AuthUser {
  const authenticated = requireRole(user, ['ADMIN', 'STUDENT'])
  if (authenticated.role !== 'ADMIN' && authenticated.id !== ownerId) {
    throw new ApiError(403, 'FORBIDDEN', 'You do not have permission to access this record.')
  }
  return authenticated
}
