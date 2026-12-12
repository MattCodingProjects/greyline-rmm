import { useCallback, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useDebouncedSearchParam, Q_DEBOUNCE_MS } from './useDebouncedSearchParam'
import type { AlertsListRange } from './filterRange'

export type AlertsListFilter = {
  severity?: 'CRITICAL' | 'WARNING' | 'INFO'
  status: 'resolved' | 'unresolved' | 'all'
  companyId?: string
  range: AlertsListRange
  q: string
}

const DEFAULTS: AlertsListFilter = {
  severity: undefined,
  status: 'unresolved',
  companyId: undefined,
  range: '24h',
  q: '',
}

function parseSeverity(v: string | null): AlertsListFilter['severity'] {
  if (v === 'CRITICAL' || v === 'WARNING' || v === 'INFO') return v
  return undefined
}

function parseStatus(v: string | null): AlertsListFilter['status'] {
  if (v === 'resolved' || v === 'unresolved' || v === 'all') return v
  return DEFAULTS.status
}

function parseRange(v: string | null): AlertsListRange {
  if (v === '1h' || v === '24h' || v === '7d' || v === '30d' || v === 'all') return v
  return DEFAULTS.range
}

export function useUrlFilters(): [AlertsListFilter, (next: Partial<AlertsListFilter>) => void] {
  const [searchParams, setSearchParams] = useSearchParams()
  const [q, setQ] = useDebouncedSearchParam('q', Q_DEBOUNCE_MS)

  const filter = useMemo<AlertsListFilter>(() => ({
    severity: parseSeverity(searchParams.get('severity')),
    status:   parseStatus(searchParams.get('status')),
    companyId: searchParams.get('companyId') ?? undefined,
    range:    parseRange(searchParams.get('range')),
    q,
  }), [searchParams, q])

  const setFilter = useCallback((patch: Partial<AlertsListFilter>) => {
    if (Object.prototype.hasOwnProperty.call(patch, 'q')) {
      setQ(patch.q ?? '')
    }

    const others: Array<keyof AlertsListFilter> = ['severity', 'status', 'companyId', 'range']
    if (others.some(k => Object.prototype.hasOwnProperty.call(patch, k))) {
      setSearchParams(prev => {
        const next = new URLSearchParams(prev)
        for (const key of others) {
          if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
          const value = patch[key]
          const isDefault =
            value === undefined ||
            value === DEFAULTS[key] ||
            (typeof value === 'string' && value.length === 0)
          if (isDefault) next.delete(key)
          else next.set(key, String(value))
        }
        return next
      }, { replace: true })
    }
  }, [setSearchParams, setQ])

  return [filter, setFilter]
}
