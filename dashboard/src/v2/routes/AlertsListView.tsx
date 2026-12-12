import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { apiFetch } from '../../api'
import { useAlerts } from '../hooks/useAlerts'
import { useUrlFilters, convertRangeToSince } from '../hooks/useUrlFilters'
import { AlertsToolbar } from '../panels/AlertsToolbar'
import { AlertsList } from '../panels/AlertsList'
import { BulkActionBar } from '../panels/BulkActionBar'
import type { Alert } from '../providers/fleetReducer'

export function AlertsListView() {
  const [filter, setFilter] = useUrlFilters()
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)

  const since = useMemo(() => convertRangeToSince(filter.range), [filter.range])
  const alerts = useAlerts({
    severity: filter.severity,
    status: filter.status,
    companyId: filter.companyId,
    since,
    q: filter.q,
  })

  const hasNonDefaultFilters =
    filter.severity !== undefined ||
    filter.status !== 'unresolved' ||
    filter.companyId !== undefined ||
    filter.range !== '24h' ||
    (filter.q?.length ?? 0) > 0

  const emptyVariant: 'no-data' | 'no-matches' | 'no-search-matches' =
    !hasNonDefaultFilters
      ? 'no-data'
      : (filter.q?.length ?? 0) > 0
        ? 'no-search-matches'
        : 'no-matches'

  const onToggleSelect = useCallback((id: Alert['id']) => {
    setSelection(prev => {
      const next = new Set(prev)
      const key = String(id)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const onToggleSelectAll = useCallback(() => {
    setSelection(prev => {
      const visibleIds = alerts.map(a => String(a.id))
      if (prev.size === alerts.length && visibleIds.every(id => prev.has(id))) {
        return new Set()
      }
      return new Set(visibleIds)
    })
  }, [alerts])

  const onClearAll = useCallback(() => {
    setFilter({
      severity: undefined,
      status: 'unresolved',
      companyId: undefined,
      range: '24h',
      q: '',
    })
  }, [setFilter])

  const onResolveOne = useCallback(async (id: Alert['id']) => {
    try {
      const r = await apiFetch(`/api/alerts/${id}/resolve`, { method: 'PATCH' })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      toast.success('Alert resolved')
    } catch (e) {
      toast.error(`Resolve failed: ${(e as Error).message}`)
    }
  }, [])

  const bulkAction = useCallback(async (
    kind: 'resolve' | 'delete',
  ) => {
    if (selection.size === 0 || busy) return
    setBusy(true)
    const ids = Array.from(selection)
    const verb = kind === 'resolve' ? 'Resolved' : 'Deleted'
    const url = (id: string) => kind === 'resolve'
      ? `/api/alerts/${id}/resolve`
      : `/api/alerts/${id}`
    const method = kind === 'resolve' ? 'PATCH' : 'DELETE'

    const results = await Promise.allSettled(
      ids.map(id => apiFetch(url(id), { method }).then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return id
      })),
    )

    const okIds = results
      .map((r, i) => r.status === 'fulfilled' ? ids[i] : null)
      .filter((x): x is string => x !== null)
    const failIds = ids.filter(id => !okIds.includes(id))

    if (failIds.length === 0) {
      toast.success(`${verb} ${okIds.length}`)
      setSelection(new Set())
    } else if (okIds.length === 0) {
      toast.error(`All ${failIds.length} failed`)
    } else {
      toast.warning(`${verb} ${okIds.length} of ${ids.length} · ${failIds.length} failed`)
      setSelection(new Set(failIds))
    }
    setBusy(false)
  }, [selection, busy])

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <h1 className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Alerts</h1>
      <AlertsToolbar
        filter={filter}
        onChange={setFilter}
        totalMatched={alerts.length}
        totalSelected={selection.size}
        onToggleSelectAll={onToggleSelectAll}
        hasNonDefaultFilters={hasNonDefaultFilters}
        onClearAll={onClearAll}
      />
      <BulkActionBar
        count={selection.size}
        busy={busy}
        onResolve={() => bulkAction('resolve')}
        onDelete={() => bulkAction('delete')}
        onClear={() => setSelection(new Set())}
      />
      <AlertsList
        alerts={alerts}
        selection={selection}
        onToggleSelect={onToggleSelect}
        onResolve={onResolveOne}
        emptyVariant={emptyVariant}
        searchQuery={filter.q}
        onClearFilters={onClearAll}
      />
    </div>
  )
}
