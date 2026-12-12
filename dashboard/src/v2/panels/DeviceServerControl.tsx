import { useState } from 'react'
import { Server, X } from 'lucide-react'
import { apiFetch } from '../../api'
import type { Client, ServerProfile } from '../providers/fleetReducer'
import { DataPanel } from '../primitives/DataPanel'

const EMPTY: ServerProfile = { isServer: false, watchedServices: [], eventLogScan: true, rebootCheck: true }

type Props = {
  client: Pick<Client, 'id' | 'serverProfile'>
}

async function patchProfile(clientId: string, profile: ServerProfile): Promise<void> {
  const res = await apiFetch(`/api/clients/${clientId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverProfile: profile }),
  })
  if (!res.ok) {
    const msg = await res.json().then((b: any) => b.error).catch(() => '')
    throw new Error(msg || `Failed (HTTP ${res.status})`)
  }
}

export function DeviceServerControl({ client }: Props) {
  const profile: ServerProfile = { ...EMPTY, ...(client.serverProfile ?? undefined) }
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save(next: ServerProfile) {
    setBusy(true); setError('')
    try {
      await patchProfile(client.id, next)
    } catch (e: any) {
      setError(e.message || 'Could not save server profile')
    } finally {
      setBusy(false)
    }
  }

  function addService() {
    const name = draft.trim()
    if (!name || profile.watchedServices.some(s => s.toLowerCase() === name.toLowerCase())) return
    setDraft('')
    void save({ ...profile, watchedServices: [...profile.watchedServices, name] })
  }

  function removeService(svc: string) {
    void save({ ...profile, watchedServices: profile.watchedServices.filter(s => s !== svc) })
  }

  function toggle(isServer: boolean) {
    void save({ ...profile, isServer })
  }

  return (
    <DataPanel title="Server monitoring">
      <section aria-label="Server monitoring" className="p-4 space-y-3">
        <label className="flex items-center gap-2 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={profile.isServer}
            disabled={busy}
            onChange={e => toggle(e.target.checked)}
            className="size-4 rounded border-white/20 bg-black/30 accent-accent disabled:opacity-50"
          />
          <Server className="size-4 text-slate-400" aria-hidden />
          <span>Monitor this device as a server</span>
        </label>

        {profile.isServer ? (
          <div className="space-y-2">
            <div className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Watched services</div>
            <ul aria-label="Watched services" className="flex flex-wrap gap-2">
              {profile.watchedServices.length === 0 ? (
                <li className="text-xs text-slate-500">No services watched yet.</li>
              ) : (
                profile.watchedServices.map(svc => (
                  <li
                    key={svc}
                    className="inline-flex items-center gap-1 rounded bg-black/30 border border-white/10 px-2 py-1 text-xs text-slate-200"
                  >
                    {svc}
                    <button
                      type="button"
                      aria-label={`Stop watching ${svc}`}
                      disabled={busy}
                      onClick={() => removeService(svc)}
                      className="text-slate-400 hover:text-white disabled:opacity-50"
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  </li>
                ))
              )}
            </ul>
            <div className="flex gap-2">
              <input
                placeholder="Service name…"
                value={draft}
                disabled={busy}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addService() } }}
                className="w-48 rounded bg-black/30 px-2 py-1 text-sm outline-none border border-white/10 disabled:opacity-50"
              />
              <button
                type="button"
                disabled={busy || !draft.trim()}
                onClick={addService}
                className="rounded bg-accent/20 px-2 py-1 text-xs disabled:opacity-50"
              >
                Add
              </button>
            </div>
          </div>
        ) : null}

        {error ? <p role="alert" className="text-[11px] text-red-400">{error}</p> : null}
      </section>
    </DataPanel>
  )
}
