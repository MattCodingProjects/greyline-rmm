import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../../api'
import { useAuth } from '../providers/AuthProvider'
import { buildOperatorProvenance } from '../lib/operatorDispatch'

type Device = { id: string; name?: string; status?: string }
type Props = { company: { id: string; name: string }; devices: Device[] }

type OffboardResponse = {
  ok: boolean
  results: Array<{ clientId: string; name: string; stopped: boolean; warnings: string[] }>
  // psrDeregistered: true = removed, false = removal failed (re-run to retry),
  // null = the company was never PSR-registered (nothing to remove).
  company: { orchestratorTokensRevoked: number; enrollmentCodesRevoked: number; psrDeregistered: boolean | null }
  tombstoneId: string
  warnings: string[]
}

// Full customer offboarding: every device is decommissioned (stopped where
// possible, blocked always), the WhatsApp bot stops recognizing them, and
// their enrollment codes + chatbot tokens are revoked. Admin-only, typed-name
// confirm. Safe to re-run — a failed external step (PSR) is retried.
export function CustomerOffboardControl({ company, devices }: Props) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<OffboardResponse | null>(null)

  if (user?.role !== 'admin') return null

  async function run() {
    setBusy(true)
    setError('')
    try {
      // Sign a stop for each ONLINE device (offline ones can't receive it).
      const stopProvenances: Record<string, unknown> = {}
      for (const d of devices.filter((x) => x.status === 'online')) {
        const signed = await buildOperatorProvenance(d.id, 'agent_decommission', {})
        if (signed) stopProvenances[d.id] = signed
      }
      const res = await apiFetch(`/api/companies/${company.id}/decommission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmName: typed, stopProvenances }),
      })
      // Default the shape so a malformed 200 can't crash the success render.
      const body = await res.json().catch(() => ({ results: [], company: {}, warnings: [] }))
      if (!res.ok) throw new Error(body.error || `Failed (HTTP ${res.status})`)
      setDone(body as OffboardResponse)
    } catch (e: any) {
      setError(e.message || 'Offboard failed')
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    return (
      <section className="rounded-md border border-red-500/30 bg-brand-panel p-3">
        <h3 className="text-sm font-semibold text-red-300">{company.name} offboarded</h3>
        <ul className="mt-2 space-y-1 text-xs text-slate-200">
          {(done.results ?? []).map((r) => (
            <li key={r.clientId}>
              {r.stopped ? '✓' : '–'} {r.name}: {r.stopped ? 'agent stopped + blocked' : 'blocked (not stopped)'}
            </li>
          ))}
          <li>✓ Chatbot access revoked ({done.company?.orchestratorTokensRevoked ?? 0} token{done.company?.orchestratorTokensRevoked === 1 ? '' : 's'})</li>
          <li>✓ Enrollment codes revoked ({done.company?.enrollmentCodesRevoked ?? 0})</li>
          <li>
            {done.company?.psrDeregistered === null
              ? '✓ WhatsApp: nothing to remove'
              : done.company?.psrDeregistered
                ? '✓ WhatsApp bot identities removed'
                : '– WhatsApp identities NOT removed (see warnings — re-run to retry)'}
          </li>
        </ul>
        {(done.warnings ?? []).length > 0 ? (
          <ul className="mt-2 space-y-1 text-[11px] text-yellow-300/90">
            {(done.warnings ?? []).map((w, i) => <li key={i}>⚠ {w}</li>)}
          </ul>
        ) : null}
        <button
          type="button"
          onClick={() => navigate('/customers')}
          className="mt-3 rounded bg-white/[0.04] border border-white/[0.09] text-[#c9cbd0] hover:bg-white/[0.07] px-3 py-1 text-xs"
        >
          Back to customers
        </button>
      </section>
    )
  }

  return (
    <section className="rounded-md border border-red-500/30 bg-brand-panel p-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-red-300">Offboard customer</h3>
          <p className="text-[11px] text-slate-400">
            Permanently removes {company.name} from Greyline: devices are stopped
            (where reachable) and blocked, their WhatsApp bot access is cut, and their enrollment codes stop working.
          </p>
        </div>
        {!confirming ? (
          <button
            type="button"
            onClick={() => { setConfirming(true); setError(''); setTyped('') }}
            className="shrink-0 rounded border border-severity-crit/40 text-severity-crit bg-transparent hover:bg-severity-crit/10 px-3 py-1 text-xs"
          >
            Offboard customer…
          </button>
        ) : null}
      </div>

      {confirming ? (
        <div className="mt-3 rounded border border-red-500/30 bg-black/20 p-2">
          <p className="text-xs text-slate-200">
            This affects <span className="font-semibold">{devices.length} devices</span>. Type{' '}
            <span className="font-semibold">{company.name}</span> to confirm.
          </p>
          <input
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={company.name}
            className="mt-2 w-full rounded border border-white/[0.09] bg-black/30 px-2 py-1 text-xs text-slate-100"
          />
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy || typed !== company.name}
              onClick={run}
              className="rounded bg-severity-crit text-white hover:bg-[#e5555b] px-3 py-1 text-xs disabled:opacity-50"
            >
              {busy ? 'Offboarding…' : `Offboard ${company.name}`}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => { setConfirming(false); setError('') }}
              className="rounded bg-white/[0.04] border border-white/[0.09] text-[#c9cbd0] hover:bg-white/[0.07] px-3 py-1 text-xs disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
          {error ? <div role="alert" className="mt-2 text-[11px] text-red-400">{error}</div> : null}
        </div>
      ) : null}
    </section>
  )
}
