import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../../api'

type Props = {
  client: { id: string; name?: string; status?: string }
}

// Permanently remove a device from the monitor (clears its metrics + alerts too,
// server-side). Two-step confirm to avoid accidental deletes; the DELETE route
// emits `client_list`, so the fleet grid updates on its own — we navigate home
// since this device's detail page no longer exists.
export function DeviceDangerControl({ client }: Props) {
  const navigate = useNavigate()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const online = client.status === 'online'

  async function remove() {
    setBusy(true)
    setError('')
    try {
      const res = await apiFetch(`/api/clients/${client.id}`, { method: 'DELETE' })
      if (!res.ok) {
        const msg = await res.json().then((b: any) => b.error).catch(() => '')
        throw new Error(msg || `Failed (HTTP ${res.status})`)
      }
      navigate('/')
    } catch (e: any) {
      setError(e.message || 'Could not remove device')
      setBusy(false)
    }
  }

  return (
    <section className="rounded-md border border-red-500/30 bg-brand-panel p-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-red-300">Remove device</h3>
          <p className="text-[11px] text-slate-400">
            Permanently deletes this device and its metrics and alerts from the monitor. This cannot be undone.
          </p>
        </div>
        {!confirming ? (
          <button
            type="button"
            onClick={() => { setConfirming(true); setError('') }}
            className="shrink-0 rounded border border-severity-crit/40 text-severity-crit bg-transparent hover:bg-severity-crit/10 px-3 py-1 text-xs"
          >
            Remove…
          </button>
        ) : null}
      </div>

      {confirming ? (
        <div className="mt-3 rounded border border-red-500/30 bg-black/20 p-2">
          <p className="text-xs text-slate-200">
            Delete <span className="font-semibold">{client.name || client.id}</span>?
          </p>
          {online ? (
            <p className="mt-1 text-[11px] text-yellow-300/90">
              This device is online — if its agent is still running it will re-register shortly.
              Uninstall the agent first for a permanent removal.
            </p>
          ) : null}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={remove}
              className="rounded bg-severity-crit text-white hover:bg-[#e5555b] px-3 py-1 text-xs disabled:opacity-50"
            >
              {busy ? 'Removing…' : 'Yes, remove'}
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
