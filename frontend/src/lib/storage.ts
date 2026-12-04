import { apiFetch, privateFileUrl } from './apiClient'
import { uploadDirectFile } from './directUpload'

export type StorageBucket = 'course-files' | 'certificates' | 'gallery' | 'career-files' | 'profile-images' | 'homecare-files' | 'admission-files'
export type UploadedFile = { path: string; name: string; type: string; size: number }

const SAFE_NAME = /^[a-z0-9][a-z0-9._-]*$/i

export async function uploadStoredFile(bucket: StorageBucket, pathPrefix: string, file: File, rules: { accept: string; maxBytes: number }): Promise<UploadedFile> {
  if (!file.size) throw new Error('The selected file is empty.')
  if (file.size > rules.maxBytes) throw new Error(`File is too large. Maximum size is ${Math.ceil(rules.maxBytes / 1024 / 1024)} MB.`)
  const accepted = rules.accept.split(',').map(item => item.trim().toLowerCase())
  const extension = file.name.split('.').pop()?.toLowerCase() || ''
  const typeAllowed = accepted.includes(file.type.toLowerCase()) || accepted.includes(`.${extension}`) || accepted.includes('*/*')
  if (!typeAllowed) throw new Error('This file type is not supported.')

  const baseName = file.name.normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-').toLowerCase()
  if (!SAFE_NAME.test(baseName)) throw new Error('The file name is not safe.')
  const result = await uploadDirectFile(
    file,
    async () => apiFetch('/files', { method: 'POST', body: JSON.stringify({ action: 'create-upload', bucket, name: file.name, type: file.type, size: file.size }) }),
    async uploadToken => apiFetch('/files', { method: 'POST', body: JSON.stringify({ action: 'complete-upload', bucket, uploadToken }) }, 120_000),
  )
  return result.data as UploadedFile
}

export async function createPrivateFileUrl(bucket: StorageBucket, path: string, _expiresIn = 300): Promise<string> {
  return privateFileUrl(bucket, path)
}
export async function removeStoredFile(bucket: StorageBucket, path?: string) {
  if (!path) return
  await apiFetch('/files', { method: 'POST', body: JSON.stringify({ bucket, path, action: 'delete' }) })
}
export async function moveStoredFile(bucket: StorageBucket, from: string, to: string) {
  const result = await apiFetch('/files', { method: 'POST', body: JSON.stringify({ bucket, path: from, to, action: 'move' }) })
  return result.data.path as string
}
