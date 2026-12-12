import { useState } from 'react'
import { ShieldCheck, ShieldOff } from 'lucide-react'
import { apiFetch } from '../../api'
import type { Client } from '../providers/fleetReducer'
import { DataPanel } from '../primitives/DataPanel'

type Props = {
  client: Pick<Client, 'id' | 'operatorEnforce'>
}

async function patchEnforce(clientId: string, operatorEnforce: boolean): Promise<void> {
  const res = await apiFetch(`/api/clients/${clientId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operatorEnforce }),
  })
  if (!res.ok) {
    const msg = await res.json().then((b: any) => b.error).catch(() => '')
    throw new Error(msg || `Failed (HTTP ${res.status})`)
  }
}

export function DeviceSecurityControl({ client }: Props) {
  const enforced = Boolean(client.operatorEnforce)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)

  async function set(next: boolean) {
    setBusy(true); setError('')
    try {
      await patchEnforce(client.id, next)
      setConfirming(false)
    } catch (e: any) {
      setError(e.message || 'Could not update enforcement')
    } finally {
      setBusy(false)
    }
  }

  return (
    <DataPanel title="Action signing">
      <section aria-label="Action signing enforcement" className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          {enforced ? (
            <ShieldCheck className="size-5 text-emerald-400" aria-hidden />
          ) : (
            <ShieldOff className="size-5 text-slate-500" aria-hidden />
          )}
          <div>
            <div className="text-sm text-slate-200">
              {enforced ? 'Enforced' : 'Not enforced'}
            </div>
            <div className="text-[11px] text-slate-500">
              {enforced
                ? 'This device rejects any action that is not cryptographically signed by an enrolled operator.'
                : 'Actions run without signature verification (signed when a browser is enrolled, but unsigned actions still execute).'}
            </div>
          </div>
        </div>

        {confirming && !enforced ? (
          <div className="rounded-md border border-amber-900/50 bg-amber-950/40 p-3 text-[11px] text-amber-200 space-y-1">
            <p className="font-medium text-amber-100">Require signed actions on this device?</p>
            <p>The agent will <strong>reject any unsigned action</strong>. Make sure an operator browser is enrolled at <span className="text-amber-100">/account/security</span> and this device&apos;s agent has been rebuilt with signature verification.</p>
            <p>Do <strong>not</strong> enforce a device the WhatsApp bot remediates — chatbot dispatch is not signed yet and would be rejected.</p>
          </div>
        ) : null}

        <div className="flex gap-2">
          {enforced ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void set(false)}
              className="rounded-md border border-white/15 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/5 disabled:opacity-50"
            >
              {busy ? 'Disabling…' : 'Disable enforcement'}
            </button>
          ) : confirming ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void set(true)}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {busy ? 'Enabling…' : 'Confirm'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => { setConfirming(false); setError('') }}
                className="rounded-md border border-white/15 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5 disabled:opacity-50"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => { setConfirming(true); setError('') }}
              className="rounded-md bg-accent/20 border border-accent/40 px-3 py-1.5 text-xs font-medium text-accent-light hover:bg-accent/30 disabled:opacity-50"
            >
              Require signed actions
            </button>
          )}
        </div>

        {error ? <p role="alert" className="text-[11px] text-red-400">{error}</p> : null}
      </section>
    </DataPanel>
  )
}
