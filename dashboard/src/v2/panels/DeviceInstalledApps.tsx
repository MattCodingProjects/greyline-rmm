import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, Package, SearchX, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { apiFetch } from '../../api'
import socket from '../../socket'
import { signedActionBody } from '../lib/operatorDispatch'
import { useDeviceInstalledApps, type DeviceAppRow } from '../hooks/useDeviceInstalledApps'
import { useFleet } from '../providers/FleetProvider'
import { type Client } from '../providers/fleetReducer'
import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'
import { Skeleton } from '../primitives/Skeleton'
import { Button } from '../ui/button'
import { timeAgo } from '../utils/timeAgo'

function sortApps(apps: DeviceAppRow[]): DeviceAppRow[] {
  return [...apps].sort((a, b) => {
    if (a.outdated !== b.outdated) return a.outdated ? -1 : 1
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })
}

type Props = { clientId: string }

export function DeviceInstalledApps({ clientId }: Props) {
  const { apps, collectedAt, loading, error } = useDeviceInstalledApps(clientId)

  const { state } = useFleet()
  const client = state.clients.find((c: Client) => c.id === clientId)
  const isOnline = client?.status === 'online'

  const [q, setQ] = useState('')
  const [onlyOutdated, setOnlyOutdated] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [lastDispatchedAt, setLastDispatchedAt] = useState<number | null>(null)
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // In-flight app updates: actionId → label (the app name, or 'all'). Updates run
  // async on the agent; completion arrives later as an `action_result` socket
  // event keyed by actionId, which clears the indicator + pops a result toast.
  const [pending, setPending] = useState<Record<string, string>>({})
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const updateTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const updating = Object.keys(pending).length > 0
  const updatingAll = Object.values(pending).includes('all')

  function clearPending(actionId: string) {
    const t = updateTimers.current[actionId]
    if (t) { clearTimeout(t); delete updateTimers.current[actionId] }
    setPending(prev => {
      if (!(actionId in prev)) return prev
      const next = { ...prev }
      delete next[actionId]
      return next
    })
  }

  useEffect(() => {
    if (busy && collectedAt !== null && lastDispatchedAt !== null && collectedAt >= lastDispatchedAt) {
      setBusy(false)
      if (timeoutRef.current !== null) {
        clearTimeout(timeoutRef.current)
        timeoutRef.current = null
      }
    }
  }, [busy, collectedAt, lastDispatchedAt])

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) {
        clearTimeout(timeoutRef.current)
        timeoutRef.current = null
      }
    }
  }, [])

  const UPDATE_TIMEOUT_MS = 5 * 60_000

  const dispatchUpdate = async (type: 'update_app' | 'update_all', app?: string) => {
    const label = app ?? 'all'
    try {
      const res = await apiFetch('/api/actions/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(await signedActionBody(clientId, type, app ? { app } : {})),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      let data: { actionId?: string } = {}
      try { data = await res.json() } catch { /* no/invalid body */ }
      const actionId = data.actionId
      if (actionId) {
        setPending(prev => ({ ...prev, [actionId]: label }))
        updateTimers.current[actionId] = setTimeout(() => {
          clearPending(actionId)
          toast.error(`${app ?? 'Updates'} — still running or no response from the device`)
        }, UPDATE_TIMEOUT_MS)
      }
      toast.success(app ? `Updating ${app}…` : 'Updating all apps…')
    } catch (e) {
      toast.error(`Update failed: ${(e as Error).message}`)
    }
  }

  const onRescan = async () => {
    setBusy(true)
    setConfirming(false)
    setLastDispatchedAt(Date.now())

    const timeoutId = setTimeout(() => {
      setBusy(prev => {
        if (prev) {
          toast.error('Re-scan timed out — agent may be offline or scan failed.')
        }
        return false
      })
      timeoutRef.current = null
    }, 30_000)
    timeoutRef.current = timeoutId

    try {
      const res = await apiFetch('/api/actions/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(await signedActionBody(clientId, 'list_installed_apps', {})),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    } catch (e) {
      clearTimeout(timeoutId)
      timeoutRef.current = null
      toast.error(`Re-scan failed: ${(e as Error).message}`)
      setBusy(false)
    }
  }

  // Keep the latest onRescan reachable from the (subscribe-once) socket handler.
  const onRescanRef = useRef(onRescan)
  onRescanRef.current = onRescan

  // Resolve in-flight updates as the agent reports each one back.
  useEffect(() => {
    function onResult(data: any) {
      if (!data || data.clientId !== clientId) return
      const label = pendingRef.current[data.actionId]
      if (!label) return
      const remaining = Object.keys(pendingRef.current).filter(id => id !== data.actionId)
      clearPending(data.actionId)
      if (data.status === 'success') {
        toast.success(label === 'all' ? 'All updates finished' : `${label} updated`)
      } else {
        toast.error(
          label === 'all' ? 'Some updates failed' : `${label} update failed`,
          data.stderr ? { description: String(data.stderr).slice(0, 200) } : undefined,
        )
      }
      // When the last in-flight update settles, re-scan so versions refresh.
      if (remaining.length === 0) onRescanRef.current()
    }
    socket.on('action_result', onResult)
    return () => socket.off('action_result', onResult)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId])

  // Clear any straggling update timers on unmount.
  useEffect(() => () => {
    for (const id of Object.keys(updateTimers.current)) clearTimeout(updateTimers.current[id])
  }, [])

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const filtered = apps.filter(a => {
      if (needle && !a.name.toLowerCase().includes(needle)) return false
      if (onlyOutdated && !a.outdated) return false
      return true
    })
    return sortApps(filtered)
  }, [apps, q, onlyOutdated])

  return (
    <DataPanel title="Installed software">
      {error ? (
        <div className="px-4 py-6 text-center text-xs text-red-300">
          {error.message}
        </div>
      ) : loading && collectedAt === null ? (
        <div className="px-4 py-4 space-y-2" aria-label="Loading inventory" role="status">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-5 w-full" />
          ))}
        </div>
      ) : (
        <>
          <div className="px-4 py-2 border-b border-white/5 flex items-center justify-between text-[10px] text-slate-500">
            <span>{collectedAt === null ? 'Never scanned' : `Last scanned ${timeAgo(collectedAt)}`}</span>
            <span>{visible.length} {visible.length === 1 ? 'app' : 'apps'}</span>
          </div>
          <div className="px-4 py-2 border-b border-white/5 flex items-center gap-3">
            <div className="relative flex-1 min-w-[240px]">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={q}
                onChange={e => setQ(e.target.value)}
                placeholder="Search apps..."
                className="w-full bg-white/5 border border-white/10 rounded-md pl-9 pr-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-accent/50"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyOutdated}
                onChange={() => setOnlyOutdated(v => !v)}
                className="w-3.5 h-3.5 rounded border-white/20 bg-white/5 accent-accent"
              />
              Only outdated
            </label>
            <div className="ml-auto flex items-center gap-2">
              {apps.some(a => a.outdated) && (
                <Button size="sm" variant="secondary" disabled={!isOnline || updatingAll}
                  onClick={() => dispatchUpdate('update_all')}>
                  {updatingAll ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="size-3 animate-spin" aria-hidden /> Updating…
                    </span>
                  ) : `Update all (${apps.filter(a => a.outdated).length})`}
                </Button>
              )}
              {confirming ? (
                <>
                  <span className="text-[10px] text-slate-400">
                    Re-scan this device? Takes ~10s.
                  </span>
                  <Button size="sm" variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>
                    Cancel
                  </Button>
                  <Button size="sm" variant="default" onClick={onRescan} disabled={busy}>
                    Confirm
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setConfirming(true)}
                  disabled={busy || !isOnline}
                  title={!isOnline ? 'Device offline' : undefined}
                >
                  {busy ? 'Scanning…' : 'Re-scan now'}
                </Button>
              )}
            </div>
          </div>
          {updating ? (
            <div
              role="progressbar"
              aria-label="Updating apps"
              aria-busy="true"
              className="h-0.5 w-full bg-accent/70 animate-pulse"
            />
          ) : null}
          {collectedAt === null ? (
            <EmptyState
              icon={<Package size={28} strokeWidth={1.5} />}
              title="No inventory yet."
              hint="Click Re-scan now to scan this device."
            />
          ) : apps.length === 0 ? (
            <EmptyState icon={<Package size={28} strokeWidth={1.5} />} title="No apps detected." />
          ) : visible.length === 0 ? (
            <EmptyState icon={<SearchX size={28} strokeWidth={1.5} />} title="No matches." />
          ) : (
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[10px] uppercase tracking-wider text-slate-500">
                  <th className="text-left px-4 py-2">Name</th>
                  <th className="text-left px-4 py-2 w-32">Version</th>
                  <th className="text-left px-4 py-2 w-48">Status</th>
                  <th className="text-left px-4 py-2 w-24">Action</th>
                </tr>
              </thead>
              <tbody>
                {visible.map(app => (
                  <tr key={`${app.name}:${app.version}`} className="border-t border-white/5">
                    <td className={`px-4 py-1.5 ${app.outdated ? 'text-red-300' : 'text-slate-200'}`}>{app.name}</td>
                    <td className="px-4 py-1.5 font-mono text-slate-400">{app.version}</td>
                    <td className="px-4 py-1.5 text-[11px]">
                      {app.outdated ? (
                        <span className="text-red-300">
                          outdated{app.latestVersion ? ` → ${app.latestVersion}` : ''}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-1.5">
                      {app.outdated && (
                        Object.values(pending).includes(app.name) ? (
                          <span className="inline-flex items-center gap-1.5 text-[11px] text-accent-light">
                            <Loader2 className="size-3 animate-spin" aria-hidden /> Updating…
                          </span>
                        ) : (
                          <Button size="sm" variant="ghost" disabled={!isOnline}
                            onClick={() => dispatchUpdate('update_app', app.name)}>
                            Update
                          </Button>
                        )
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </DataPanel>
  )
}
