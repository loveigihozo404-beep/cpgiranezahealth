export interface PreviewAdminTarget {
  vercelEnvironment: string | undefined
  hostname: string
  database: string
  role: string
  expectedHost: string | undefined
  expectedDatabase: string | undefined
  expectedRole: string | undefined
  confirmation: string | undefined
}

export function assertPreviewAdminTarget(target: PreviewAdminTarget): void {
  if (target.vercelEnvironment?.toLowerCase() !== 'preview') throw new Error('Admin bootstrap is allowed only for a Preview environment.')
  if (!target.hostname.toLowerCase().endsWith('.neon.tech')) throw new Error('Admin bootstrap requires a Neon Preview database host.')
  if (!target.database.toLowerCase().includes('preview')) throw new Error('Preview database name must include "preview".')
  if (!target.expectedHost || target.hostname.toLowerCase() !== target.expectedHost.trim().toLowerCase()) {
    throw new Error('Connected database host does not match the configured Preview host.')
  }
  if (!target.expectedDatabase || target.database !== target.expectedDatabase.trim()) {
    throw new Error('Connected database name does not match the configured Preview database.')
  }
  if (!target.expectedRole || target.role !== target.expectedRole.trim()) {
    throw new Error('Connected database role does not match the configured Preview bootstrap role.')
  }
  if (target.confirmation !== 'I_CONFIRM_PREVIEW_ONLY') {
    throw new Error('Set the explicit Preview-only bootstrap confirmation to continue.')
  }
}
