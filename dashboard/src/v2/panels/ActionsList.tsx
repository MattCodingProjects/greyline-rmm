import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'
import { Spinner } from '../primitives/Spinner'
import type { ActionRecord } from '../hooks/useActions'
import { ActionRow } from './ActionRow'

type EmptyVariant = 'no-data' | 'no-matches' | 'no-search-matches'

type Props = {
  actions: ActionRecord[]
  loading: boolean
  selection: Set<string>
  deviceNameById: Record<string, string>
  customerNameByClientId: Record<string, string>
  onToggle: (id: string) => void
  onLoadMore: () => void
  onClearFilters: () => void
  emptyVariant: EmptyVariant
  currentSearch: string
  atServerCap: boolean
  canLoadMore: boolean
}

export function ActionsList({
  actions,
  loading,
  selection,
  deviceNameById,
  customerNameByClientId,
  onToggle,
  onLoadMore,
  onClearFilters,
  emptyVariant,
  currentSearch,
  atServerCap,
  canLoadMore,
}: Props) {
  if (loading && actions.length === 0) {
    return (
      <DataPanel>
        <Spinner label="Loading actions…" />
      </DataPanel>
    )
  }

  if (actions.length === 0) {
    if (emptyVariant === 'no-search-matches') {
      return (
        <DataPanel>
          <EmptyState
            title={`No matches for '${currentSearch}'.`}
            hint={
              <button onClick={onClearFilters} className="underline text-accent-light">
                Clear search
              </button>
            }
          />
        </DataPanel>
      )
    }
    if (emptyVariant === 'no-matches') {
      return (
        <DataPanel>
          <EmptyState
            title="No matches for current filters."
            hint={
              <button onClick={onClearFilters} className="underline text-accent-light">
                Clear filters
              </button>
            }
          />
        </DataPanel>
      )
    }
    return (
      <DataPanel>
        <EmptyState
          title="No actions yet."
          hint="Actions dispatched by the chatbot or operators will appear here."
        />
      </DataPanel>
    )
  }

  return (
    <DataPanel>
      <ul className="divide-y divide-white/5">
        {actions.map(a => (
          <ActionRow
            key={a.id}
            action={a}
            deviceName={deviceNameById[a.clientId] || a.clientId}
            customerName={customerNameByClientId[a.clientId] || '—'}
            selected={selection.has(a.id)}
            onToggle={onToggle}
          />
        ))}
      </ul>

      {canLoadMore && !atServerCap ? (
        <div className="flex justify-center py-3">
          <button
            type="button"
            onClick={onLoadMore}
            disabled={loading}
            className="rounded-md border border-white/10 bg-white/5 px-4 py-1.5 text-xs text-slate-300 hover:bg-white/10 disabled:opacity-50"
          >
            {loading ? 'Loading…' : 'Load more'}
          </button>
        </div>
      ) : null}

      {atServerCap ? (
        <p className="text-center py-2 text-[10px] text-slate-600">Showing latest 200</p>
      ) : null}
    </DataPanel>
  )
}
