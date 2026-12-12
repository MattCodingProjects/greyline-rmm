import { useEffect, useState, useCallback } from 'react'
import { apiFetch } from '../../api'
import { useAuth } from '../providers/AuthProvider'

type Tombstone = {
  id: string
  kind: 'device' | 'company'
  clientId?: string | null
  companyId?: string | null
  displayName: string
  decommissionedAt: number
  decommissionedBy: string
  warnings: string[]
}

// Registry of everything decommissioned. Lifting a block lets that device /
// company name onboard again from scratch — the purged history never returns.
export function DecommissionsPanel() {
  const { user } = useAuth()
  const [tombs, setTombs] = useState<Tombstone[]>([])
  const [liftingId, setLiftingId] = useState<string | null>(null)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    try {
      const res = await apiFetch('/api/decommissions')
      if (res.ok) setTombs(await res.json())
    } catch { /* transient — keep the last list */ }
  }, [])

  useEffect(() => { if (user?.role === 'admin') void refresh() }, [user, refresh])

  if (user?.role !== 'admin') return null

  async function lift(id: string) {
    setError('')
    try {
      const res = await apiFetch(`/api/decommissions/${id}`, { method: 'DELETE' })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error((body as any).error || `Failed (HTTP ${res.status})`)
      }
      setLiftingId(null)
      await refresh()
    } catch (e: any) {
      setError(e.message || 'Lift failed')
    }
  }

  // Company re-POST is idempotent server-side: it retries the PSR deregister
  // and re-runs the (now no-op) device loop, refreshing the tombstone warnings.
  async function retryCleanup(t: Tombstone) {
    setError('')
    setRetryingId(t.id)
    try {
      const res = await apiFetch(`/api/companies/${t.companyId}/decommission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmName: t.displayName }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error((body as any).error || `Failed (HTTP ${res.status})`)
      }
      await refresh()
    } catch (e: any) {
      setError(e.message || 'Retry failed')
    } finally {
      setRetryingId(null)
    }
  }

  return (
    <section className="rounded-md border border-white/[0.09] bg-brand-panel p-3">
      <h3 className="text-sm font-semibold text-slate-200">Decommissioned</h3>
      <p className="text-[11px] text-slate-400">
        Devices and customers permanently blocked from the service. Lifting a block reopens
        onboarding — deleted history does not come back.
      </p>
      {tombs.length === 0 ? (
        <p className="mt-2 text-xs text-slate-500">Nothing decommissioned.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {tombs.map((t) => (
            <li key={t.id} className="rounded border border-white/[0.06] bg-black/20 p-2">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <span className="text-xs font-semibold text-slate-100">{t.displayName}</span>
                  <span className="ml-2 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] uppercase text-slate-400">{t.kind}</span>
                  <p className="text-[11px] text-slate-500">
                    {new Date(t.decommissionedAt).toLocaleString()} by {t.decommissionedBy}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {t.kind === 'company' && t.companyId ? (
                    <button
                      type="button"
                      disabled={retryingId === t.id}
                      onClick={() => retryCleanup(t)}
                      className="rounded border border-white/[0.12] text-slate-300 hover:bg-white/[0.06] px-2 py-1 text-[11px] disabled:opacity-50"
                    >
                      {retryingId === t.id ? 'Retrying…' : 'Retry external cleanup'}
                    </button>
                  ) : null}
                  {liftingId === t.id ? (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => lift(t.id)}
                        className="rounded bg-severity-crit text-white hover:bg-[#e5555b] px-2 py-1 text-[11px]"
                      >
                        Confirm lift
                      </button>
                      <button
                        type="button"
                        onClick={() => setLiftingId(null)}
                        className="rounded bg-white/[0.04] border border-white/[0.09] text-[#c9cbd0] px-2 py-1 text-[11px]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setLiftingId(t.id)}
                      className="rounded border border-white/[0.12] text-slate-300 hover:bg-white/[0.06] px-2 py-1 text-[11px]"
                    >
                      Lift block
                    </button>
                  )}
                </div>
              </div>
              {t.warnings.length > 0 ? (
                <ul className="mt-1 space-y-0.5 text-[11px] text-yellow-300/90">
                  {t.warnings.map((w, i) => <li key={i}>⚠ {w}</li>)}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {error ? <div role="alert" className="mt-2 text-[11px] text-red-400">{error}</div> : null}
    </section>
  )
}
