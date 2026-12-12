import { apiFetch } from '../../api'

export type EnrollmentCodeStatus = 'active' | 'expired' | 'exhausted' | 'revoked'

export type EnrollmentCode = {
  id: string
  companyId: string
  companyName: string
  label?: string
  maxUses: number
  usedCount: number
  expiresAt: number
  createdBy: string
  createdAt: number
  lastUsedAt?: number | null
  status: EnrollmentCodeStatus
}

export type CreateEnrollmentCodeParams = {
  companyId: string
  maxUses: number
  ttlHours: number
  label?: string
}

export type CreateEnrollmentCodeResult = {
  code: string
  record: EnrollmentCode
}

// Uses apiFetch (relative URLs) — not the `api` wrapper — so calls resolve
// through Caddy on the same origin in prod. The `api` wrapper prefixes
// VITE_SERVER_URL || 'http://localhost:3001', which breaks the prod build
// from the user's browser when VITE_SERVER_URL is unset (documented footgun).
async function readError(res: Response): Promise<string> {
  return res
    .json()
    .then((b: any) => b.error)
    .catch(() => '')
}

export async function listEnrollmentCodes(): Promise<EnrollmentCode[]> {
  const res = await apiFetch('/api/enrollment-codes')
  if (!res.ok) {
    throw new Error((await readError(res)) || `Failed (HTTP ${res.status})`)
  }
  return res.json()
}

export async function createEnrollmentCode(
  params: CreateEnrollmentCodeParams,
): Promise<CreateEnrollmentCodeResult> {
  const res = await apiFetch('/api/enrollment-codes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  })
  if (!res.ok) {
    throw new Error((await readError(res)) || `Failed (HTTP ${res.status})`)
  }
  return res.json()
}

export async function revokeEnrollmentCode(
  id: string,
): Promise<{ ok: boolean; id: string }> {
  const res = await apiFetch(`/api/enrollment-codes/${id}`, { method: 'DELETE' })
  if (!res.ok) {
    throw new Error((await readError(res)) || `Failed (HTTP ${res.status})`)
  }
  return res.json()
}
