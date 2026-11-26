import { ApiError } from './errors.ts'

export function requireJsonObject(value: unknown): Record<string, unknown> {
  let body = value
  if (typeof value === 'string') {
    if (Buffer.byteLength(value, 'utf8') > 1_048_576) {
      throw new ApiError(413, 'REQUEST_TOO_LARGE', 'The request body is too large.')
    }
    try {
      body = JSON.parse(value)
    } catch {
      throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON.')
    }
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be a JSON object.')
  }
  return body as Record<string, unknown>
}

export function validateEmail(value: unknown): string {
  if (typeof value !== 'string') throw new ApiError(422, 'VALIDATION_ERROR', 'Enter a valid email address.')
  const email = value.trim().toLowerCase()
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Enter a valid email address.')
  }
  return email
}

export function validateNewPassword(value: unknown): string {
  if (typeof value !== 'string') throw new ApiError(422, 'VALIDATION_ERROR', 'Password must be at least 8 characters.')
  const byteLength = Buffer.byteLength(value, 'utf8')
  if (value.length < 8 || byteLength > 72) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Password must be at least 8 characters and no more than 72 UTF-8 bytes.')
  }
  return value
}

export function validateIdentifier(value: unknown, label = 'Value'): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_]{0,62}$/.test(value)) {
    throw new ApiError(422, 'VALIDATION_ERROR', `${label} is invalid.`)
  }
  return value
}

export function validateSlug(value: unknown): string {
  if (typeof value !== 'string' || value.length > 180 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'A valid course slug is required.')
  }
  return value
}
