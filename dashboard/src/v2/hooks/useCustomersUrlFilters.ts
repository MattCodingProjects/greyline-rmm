import { useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useDebouncedSearchParam, Q_DEBOUNCE_MS } from './useDebouncedSearchParam'
import type { CustomersSort } from './selectors'

export type CustomersFilter = {
  q: string
  sort: CustomersSort
}

function parseCustomersSort(v: string | null): CustomersSort {
  if (v === 'alpha' || v === 'devices' || v === 'severity') return v
  if (v !== null && v !== '') {
    console.warn(`[useCustomersUrlFilters] unknown sort value: ${v}, falling back to 'severity'`)
  }
  return 'severity'
}

export function useCustomersUrlFilters(): {
  filter: CustomersFilter
  setFilter: (patch: Partial<CustomersFilter>) => void
  clearAll: () => void
} {
  const [searchParams, setSearchParams] = useSearchParams()
  const [q, setQ] = useDebouncedSearchParam('q', Q_DEBOUNCE_MS)

  const filter: CustomersFilter = {
    q,
    sort: parseCustomersSort(searchParams.get('sort')),
  }

  const setFilter = useCallback((patch: Partial<CustomersFilter>) => {
    if (Object.prototype.hasOwnProperty.call(patch, 'q')) {
      setQ(patch.q ?? '')
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'sort')) {
      setSearchParams(prev => {
        const next = new URLSearchParams(prev)
        const value = patch.sort
        if (value === undefined || value === 'severity') {
          next.delete('sort')
        } else {
          next.set('sort', value)
        }
        return next
      }, { replace: true })
    }
  }, [setSearchParams, setQ])

  const clearAll = useCallback(() => {
    setQ('')
    setSearchParams(new URLSearchParams(), { replace: true })
  }, [setSearchParams, setQ])

  return { filter, setFilter, clearAll }
}
