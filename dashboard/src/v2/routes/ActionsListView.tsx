import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { apiFetch } from '../../api'
import { useActions } from '../hooks/useActions'
import { useActionsUrlFilters } from '../hooks/useUrlFilters'
import { useFleet } from '../providers/FleetProvider'
import { ActionsToolbar } from '../panels/ActionsToolbar'
import { ActionsList } from '../panels/ActionsList'
import { ActionsBulkActionBar } from '../panels/ActionsBulkActionBar'

export function ActionsListView() {
  const { filter, setFilter, clearAll } = useActionsUrlFilters()
  const { actions, loading, refetch } = useActions(filter)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const { state } = useFleet()

  const deviceNameById = useMemo(() => {
    const out: Record<string, string> = {}
    for (const c of state.clients) out[c.id] = String(c.name ?? c.id)
    return out
  }, [state.clients])

  const customerNameByClientId = useMemo(() => {
    const companyNameById: Record<string, string> = {}
    for (const co of state.companies) companyNameById[co.id] = String(co.name ?? co.id)
    const out: Record<string, string> = {}
    for (const c of state.clients) {
      if (c.companyId) out[c.id] = companyNameById[c.companyId] ?? '—'
    }
    return out
  }, [state.clients, state.companies])

  const hasNonDefaultFilters =
    filter.status !== undefined ||
    filter.type !== undefined ||
    filter.companyId !== undefined ||
    filter.clientId !== undefined ||
    (filter.q?.length ?? 0) > 0

  const emptyVariant: 'no-data' | 'no-matches' | 'no-search-matches' =
    !hasNonDefaultFilters
      ? 'no-data'
      : (filter.q?.length ?? 0) > 0
        ? 'no-search-matches'
        : 'no-matches'

  const atServerCap = actions.length === 200
  const canLoadMore = actions.length === filter.limit && filter.limit < 200

  const onToggle = useCallback((id: string) => {
    setSelection(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const onToggleSelectAll = useCallback(() => {
    setSelection(prev => {
      const ids = actions.map(a => a.id)
      if (prev.size === actions.length && ids.every(id => prev.has(id))) {
        return new Set()
      }
      return new Set(ids)
    })
  }, [actions])

  const onLoadMore = useCallback(() => {
    setFilter({ limit: Math.min(filter.limit + 50, 200) })
  }, [filter.limit, setFilter])

  const onBulkDelete = useCallback(async () => {
    if (selection.size === 0 || busy) return
    setBusy(true)
    const ids = Array.from(selection)
    try {
      const res = await apiFetch('/api/actions/batch-delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      toast.success(`Deleted ${data.deleted ?? ids.length} action${(data.deleted ?? ids.length) === 1 ? '' : 's'}`)
      setSelection(new Set())
      await refetch()
    } catch (e) {
      toast.error(`Delete failed: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }, [selection, busy, refetch])

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <h1 className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Actions</h1>
      <ActionsToolbar
        filter={filter}
        onChange={setFilter}
        onClearAll={clearAll}
        totalMatched={actions.length}
        totalSelected={selection.size}
        onToggleSelectAll={onToggleSelectAll}
        hasNonDefaultFilters={hasNonDefaultFilters}
      />
      <ActionsBulkActionBar
        count={selection.size}
        busy={busy}
        onDelete={onBulkDelete}
        onClear={() => setSelection(new Set())}
      />
      <ActionsList
        actions={actions}
        loading={loading}
        selection={selection}
        deviceNameById={deviceNameById}
        customerNameByClientId={customerNameByClientId}
        onToggle={onToggle}
        onLoadMore={onLoadMore}
        onClearFilters={clearAll}
        emptyVariant={emptyVariant}
        currentSearch={filter.q ?? ''}
        atServerCap={atServerCap}
        canLoadMore={canLoadMore}
      />
    </div>
  )
}
