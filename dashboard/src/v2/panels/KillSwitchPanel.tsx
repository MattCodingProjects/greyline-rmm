import { useEffect, useState } from 'react'
import { getDispatchHalt, setDispatchHalt } from '../../api'

type HaltScope = { halted: boolean; by?: string; at?: string; reason?: string }
type HaltState = { fleet: HaltScope; companies: Record<string, HaltScope>; clients: Record<string, HaltScope> }

export function KillSwitchPanel() {
  const [state, setState] = useState<HaltState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    getDispatchHalt()
      .then((s: HaltState) => setState(s))
      .catch(() => {})
  }, [])

  const fleetHalted = !!state?.fleet?.halted

  async function toggleFleet() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const reason = fleetHalted ? 'cleared by operator' : 'operator halt'
      const { state: next } = await setDispatchHalt({ scope: 'fleet', halted: !fleetHalted, reason })
      setState(next)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not update kill-switch')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      aria-labelledby="killswitch-heading"
      className="rounded-lg border border-white/10 bg-black/30 px-5 py-4 space-y-3"
    >
      <h2
        id="killswitch-heading"
        className="text-[10px] uppercase tracking-wider text-slate-500"
      >
        Dispatch kill-switch
      </h2>

      {fleetHalted && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded border border-severity-crit/40 bg-severity-crit/10 px-3 py-2 text-sm text-severity-crit"
        >
          <span className="font-semibold">Dispatch halted (fleet-wide)</span>
          <span className="text-slate-400">— mutating actions are blocked. Read-only diagnostics still allowed.</span>
        </div>
      )}

      {error && (
        <div role="alert" className="text-sm text-severity-warn">
          {error}
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={busy || state === null}
          onClick={toggleFleet}
          aria-label={fleetHalted ? 'Resume dispatch' : 'Halt all dispatch'}
          className={[
            'rounded px-4 py-2 text-sm font-medium transition-colors',
            'disabled:opacity-40 disabled:cursor-not-allowed',
            fleetHalted
              ? 'bg-severity-ok/20 text-severity-ok border border-severity-ok/40 hover:bg-severity-ok/30'
              : 'bg-severity-crit/20 text-severity-crit border border-severity-crit/40 hover:bg-severity-crit/30',
          ].join(' ')}
        >
          {fleetHalted ? 'Resume dispatch' : 'Halt all dispatch'}
        </button>

        {state?.fleet?.by && fleetHalted && (
          <span className="text-xs text-slate-500">
            Halted by {state.fleet.by}
            {state.fleet.reason ? ` — ${state.fleet.reason}` : ''}
          </span>
        )}
      </div>
    </section>
  )
}
