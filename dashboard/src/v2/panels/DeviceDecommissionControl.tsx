import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../../api'
import { useAuth } from '../providers/AuthProvider'
import { buildOperatorProvenance } from '../lib/operatorDispatch'

type Props = {
  client: { id: string; name?: string; status?: string }
}

type DecommissionResponse = {
  ok: boolean
  tombstoneId: string
  results: Array<{ stopped: boolean; tokensRevoked: number; purged: boolean; warnings: string[] }>
  warnings: string[]
}

// Permanent customer-offboarding for one device: stops the agent (best-effort),
// revokes its tokens, deletes its history, and blocks it from ever reconnecting
// or re-onboarding. Admin-only; typed-name confirm (exact match, like the
// server enforces). Distinct from DeviceDangerControl's "Remove device", which
// only deletes the record.
export function DeviceDecommissionControl({ client }: Props) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState<DecommissionResponse | null>(null)

  if (user?.role !== 'admin') return null
  const canonical = client.name || client.id

  async function run() {
    setBusy(true)
    setError('')
    try {
      // Sign the stop action when this browser has an enrolled key, so
      // operatorEnforce devices accept it. Null = unsigned (fine elsewhere).
      const signed = await buildOperatorProvenance(client.id, 'agent_decommission', {})
      const res = await apiFetch(`/api/clients/${client.id}/decommission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirmName: typed,
          ...(signed ? { stopProvenance: signed } : {}),
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `Failed (HTTP ${res.status})`)
      setDone(body as DecommissionResponse)
    } catch (e: any) {
      setError(e.message || 'Decommission failed')
    } finally {
      setBusy(false)
    }
  }

  if (done) {
    const r = done.results[0]
    return (
      <section className="rounded-md border border-red-500/30 bg-brand-panel p-3">
        <h3 className="text-sm font-semibold text-red-300">Device decommissioned</h3>
        <ul className="mt-2 space-y-1 text-xs text-slate-200">
          <li>{r?.stopped ? '✓ Agent stopped on the device' : '– Agent not stopped (see warnings)'}</li>
          <li>✓ Blocked from reconnecting or re-onboarding ({r?.tokensRevoked ?? 0} token{(r?.tokensRevoked ?? 0) === 1 ? '' : 's'} revoked)</li>
          <li>✓ History deleted from the monitor</li>
        </ul>
        {done.warnings.length > 0 ? (
          <ul className="mt-2 space-y-1 text-[11px] text-yellow-300/90">
            {done.warnings.map((w, i) => <li key={i}>⚠ {w}</li>)}
          </ul>
        ) : null}
        <button
          type="button"
          onClick={() => navigate('/')}
          className="mt-3 rounded bg-white/[0.04] border border-white/[0.09] text-[#c9cbd0] hover:bg-white/[0.07] px-3 py-1 text-xs"
        >
          Back to fleet
        </button>
      </section>
    )
  }

  return (
    <section className="rounded-md border border-red-500/30 bg-brand-panel p-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-red-300">Decommission device</h3>
          <p className="text-[11px] text-slate-400">
            Stops the agent on the device, blocks it from ever reconnecting, and deletes its history here.
            For offboarding a machine that should no longer use Greyline.
          </p>
        </div>
        {!confirming ? (
          <button
            type="button"
            onClick={() => { setConfirming(true); setError(''); setTyped('') }}
            className="shrink-0 rounded border border-severity-crit/40 text-severity-crit bg-transparent hover:bg-severity-crit/10 px-3 py-1 text-xs"
          >
            Decommission…
          </button>
        ) : null}
      </div>

      {confirming ? (
        <div className="mt-3 rounded border border-red-500/30 bg-black/20 p-2">
          <p className="text-xs text-slate-200">
            Type <span className="font-semibold">{canonical}</span> to confirm. This cannot be undone
            (an admin can lift the block later, but the history stays deleted).
          </p>
          {client.status !== 'online' ? (
            <p className="mt-1 text-[11px] text-yellow-300/90">
              Device is offline — it will be blocked, but the installed agent keeps running
              until someone uninstalls it. Every reconnect attempt is rejected.
            </p>
          ) : null}
          <input
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={canonical}
            className="mt-2 w-full rounded border border-white/[0.09] bg-black/30 px-2 py-1 text-xs text-slate-100"
          />
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy || typed !== canonical}
              onClick={run}
              className="rounded bg-severity-crit text-white hover:bg-[#e5555b] px-3 py-1 text-xs disabled:opacity-50"
            >
              {busy ? 'Decommissioning…' : 'Decommission device'}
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
