import { useState } from 'react'
import { Search } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '../../api'
import { signedActionBody } from '../lib/operatorDispatch'
import { useFleet } from '../providers/FleetProvider'
import { Button } from '../ui/button'
import { promisePool } from '../utils/promisePool'

// Cap concurrent re-scan dispatches so a large fleet doesn't fire hundreds of
// simultaneous POSTs (and agent socket emits) the instant Refresh is clicked.
const REFRESH_CONCURRENCY = 8

type Props = {
  q: string
  onChangeQ: (next: string) => void
  onlyOutdated: boolean
  onToggleOnlyOutdated: () => void
}

export function SoftwareToolbar({ q, onChangeQ, onlyOutdated, onToggleOnlyOutdated }: Props) {
  const { state } = useFleet()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  const onlineClients = state.clients.filter(c => c.status === 'online')

  const onRefresh = async () => {
    setBusy(true)
    try {
      const results = await promisePool(onlineClients, REFRESH_CONCURRENCY, async c => apiFetch('/api/actions/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(await signedActionBody(c.id, 'list_installed_apps', {})),
      }))
      const ok = results.filter(r => r.status === 'fulfilled').length
      const fail = results.length - ok
      if (fail === 0) {
        toast.success(`Inventory refresh dispatched to ${ok} devices`)
      } else {
        toast.error(`Dispatched ${ok}; ${fail} failed`)
      }
      setConfirming(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex items-center gap-3 flex-wrap">
      <div className="relative flex-1 min-w-[260px]">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
        <input
          type="text"
          value={q}
          onChange={e => onChangeQ(e.target.value)}
          placeholder="Search apps..."
          className="w-full bg-white/5 border border-white/10 rounded-md pl-9 pr-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-accent/50"
        />
      </div>

      <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
        <input
          type="checkbox"
          checked={onlyOutdated}
          onChange={onToggleOnlyOutdated}
          className="w-3.5 h-3.5 rounded border-white/20 bg-white/5 accent-accent"
          aria-label="Only outdated"
        />
        Only outdated
      </label>

      <div className="ml-auto flex items-center gap-2">
        {confirming ? (
          <>
            <span className="text-xs text-slate-400">
              Re-scan inventory on all {onlineClients.length} online devices? Takes ~10s per device.
            </span>
            <Button size="sm" variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" variant="default" onClick={onRefresh} disabled={busy}>
              {busy ? 'Dispatching…' : 'Confirm'}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setConfirming(true)} disabled={onlineClients.length === 0}>
            Refresh inventory
          </Button>
        )}
      </div>
    </div>
  )
}
