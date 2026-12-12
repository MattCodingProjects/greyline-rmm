import { CheckCircle2, SearchX } from 'lucide-react'
import type { Alert } from '../providers/fleetReducer'
import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'
import { AlertRow } from './AlertRow'

type Props = {
  alerts: Alert[]
  selection: Set<string>
  onToggleSelect: (id: Alert['id']) => void
  onResolve: (id: Alert['id']) => void
  emptyVariant: 'no-data' | 'no-matches' | 'no-search-matches'
  searchQuery: string
  onClearFilters: () => void
}

export function AlertsList({
  alerts,
  selection,
  onToggleSelect,
  onResolve,
  emptyVariant,
  searchQuery,
  onClearFilters,
}: Props) {
  if (alerts.length === 0) {
    if (emptyVariant === 'no-data') {
      return (
        <DataPanel>
          <EmptyState
            icon={<CheckCircle2 size={28} strokeWidth={1.5} className="text-severity-ok" />}
            title="Fleet is quiet."
            hint="No open alerts right now."
          />
        </DataPanel>
      )
    }
    if (emptyVariant === 'no-search-matches') {
      return (
        <DataPanel>
          <EmptyState
            icon={<SearchX size={28} strokeWidth={1.5} />}
            title={`No alerts match '${searchQuery}'.`}
            hint={
              <button onClick={onClearFilters} className="underline text-accent-light">
                Clear search
              </button>
            }
          />
        </DataPanel>
      )
    }
    return (
      <DataPanel>
        <EmptyState
          icon={<SearchX size={28} strokeWidth={1.5} />}
          title="No alerts match these filters."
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
      <ul className="divide-y divide-white/5">
        {alerts.map(a => (
          <AlertRow
            key={a.id}
            alert={a}
            selected={selection.has(String(a.id))}
            onToggleSelect={onToggleSelect}
            onResolve={onResolve}
          />
        ))}
      </ul>
    </DataPanel>
  )
}
