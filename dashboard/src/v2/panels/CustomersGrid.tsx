import type { CustomerHealth } from '../hooks/selectors'
import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'
import { Spinner } from '../primitives/Spinner'
import { CustomerCard } from './CustomerCard'

type CustomerWithLast = CustomerHealth & { lastActionAt?: number }

type Props = {
  customers: CustomerWithLast[]
  loading: boolean
  emptyVariant: 'no-data' | 'no-search-matches'
  currentSearch: string
  onClearFilters: () => void
}

export function CustomersGrid({ customers, loading, emptyVariant, currentSearch, onClearFilters }: Props) {
  if (loading && customers.length === 0) {
    return (
      <DataPanel>
        <Spinner label="Loading customers…" />
      </DataPanel>
    )
  }

  if (customers.length === 0) {
    if (emptyVariant === 'no-search-matches') {
      return (
        <DataPanel>
          <EmptyState
            title={`No customers match '${currentSearch}'.`}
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
          title="No customers connected."
          hint="Run the installer on a device to enroll your first customer."
        />
      </DataPanel>
    )
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {customers.map(c => (
        <CustomerCard key={c.id} customer={c} />
      ))}
    </div>
  )
}
