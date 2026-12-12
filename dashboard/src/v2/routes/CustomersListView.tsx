import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useFleet } from '../providers/FleetProvider'
import { useCustomersUrlFilters } from '../hooks/useUrlFilters'
import { useCustomerLastActions } from '../hooks/useCustomerLastActions'
import { selectCustomersHealth, selectUnassignedDevices } from '../hooks/selectors'
import { CustomersToolbar } from '../panels/CustomersToolbar'
import { CustomersGrid } from '../panels/CustomersGrid'

export function CustomersListView() {
  const { filter, setFilter, clearAll } = useCustomersUrlFilters()
  const { state } = useFleet()
  const { lastActionByCompanyId, loading } = useCustomerLastActions()

  const customers = useMemo(
    () => selectCustomersHealth(state, { q: filter.q, sort: filter.sort }),
    [state, filter.q, filter.sort],
  )

  const rows = useMemo(
    () => customers.map(c => ({ ...c, lastActionAt: lastActionByCompanyId[c.id] })),
    [customers, lastActionByCompanyId],
  )

  const unassignedCount = selectUnassignedDevices(state).length

  const hasNonDefaultFilters = (filter.q?.length ?? 0) > 0 || filter.sort !== 'severity'

  const emptyVariant: 'no-data' | 'no-search-matches' =
    rows.length === 0 && (filter.q?.length ?? 0) > 0
      ? 'no-search-matches'
      : 'no-data'

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <h1 className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Customers</h1>
      {unassignedCount > 0 ? (
        <Link
          to="/customers/unassigned"
          className="block rounded-lg border border-yellow-500/30 bg-yellow-500/5 px-5 py-4 hover:bg-yellow-500/10 transition-colors"
        >
          <span className="font-medium text-yellow-300">Unassigned</span>
          <span className="ml-2 text-sm text-slate-300">
            {unassignedCount} device{unassignedCount === 1 ? '' : 's'} need assigning →
          </span>
        </Link>
      ) : null}
      <CustomersToolbar
        filter={filter}
        onChange={setFilter}
        hasNonDefaultFilters={hasNonDefaultFilters}
        onClearAll={clearAll}
      />
      <CustomersGrid
        customers={rows}
        loading={loading}
        emptyVariant={emptyVariant}
        currentSearch={filter.q ?? ''}
        onClearFilters={clearAll}
      />
    </div>
  )
}
