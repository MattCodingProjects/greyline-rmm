import { useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useDebouncedSearchParam, Q_DEBOUNCE_MS } from './useDebouncedSearchParam'
import { convertRangeToSince, type AlertsListRange } from './filterRange'

// Actions list filter — separate from AlertsListFilter because the shape differs.
export type ActionsFilter = {
  status?: 'pending' | 'success' | 'failed' | 'timeout'
  type?: string       // one of the 15 canonical action types
  companyId?: string
  clientId?: string
  since?: number      // epoch ms
  q?: string
  limit: number
}

const ACTIONS_DEFAULT_RANGE: AlertsListRange = '24h'
const ACTIONS_DEFAULT_LIMIT = 50

function parseActionsStatus(v: string | null): ActionsFilter['status'] {
  if (v === 'pending' || v === 'success' || v === 'failed' || v === 'timeout') return v
  return undefined
}

function parseActionsRange(v: string | null): AlertsListRange {
  if (v === '1h' || v === '24h' || v === '7d' || v === '30d' || v === 'all') return v
  return ACTIONS_DEFAULT_RANGE
}

export function useActionsUrlFilters(nowMs?: number): {
  filter: ActionsFilter
  setFilter: (patch: Partial<Omit<ActionsFilter, 'since' | 'limit'>> & { range?: AlertsListRange; limit?: number }) => void
  clearAll: () => void
} {
  const [searchParams, setSearchParams] = useSearchParams()
  const [q, setQ] = useDebouncedSearchParam('q', Q_DEBOUNCE_MS)
  const [limit, setLimit] = useState<number>(ACTIONS_DEFAULT_LIMIT)

  const filter = useMemo<ActionsFilter>(() => {
    const resolvedNow = nowMs ?? Date.now()
    const range = parseActionsRange(searchParams.get('range'))
    const since = convertRangeToSince(range, resolvedNow)
    return {
      status:    parseActionsStatus(searchParams.get('status')),
      type:      searchParams.get('type') ?? undefined,
      companyId: searchParams.get('customer') ?? undefined,
      clientId:  searchParams.get('device') ?? undefined,
      since,
      q,
      limit,
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, q, limit])

  const setFilter = useCallback((patch: Partial<Omit<ActionsFilter, 'since' | 'limit'>> & { range?: AlertsListRange; limit?: number }) => {
    if (Object.prototype.hasOwnProperty.call(patch, 'q')) {
      setQ(patch.q ?? '')
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'limit')) {
      if (typeof patch.limit === 'number') setLimit(patch.limit)
    }

    const urlKeys: Array<{ patchKey: keyof typeof patch; urlKey: string; defaultValue?: string }> = [
      { patchKey: 'status',    urlKey: 'status' },
      { patchKey: 'type',      urlKey: 'type' },
      { patchKey: 'companyId', urlKey: 'customer' },
      { patchKey: 'clientId',  urlKey: 'device' },
      { patchKey: 'range',     urlKey: 'range', defaultValue: ACTIONS_DEFAULT_RANGE },
    ]

    if (urlKeys.some(k => Object.prototype.hasOwnProperty.call(patch, k.patchKey))) {
      setSearchParams(prev => {
        const next = new URLSearchParams(prev)
        for (const { patchKey, urlKey, defaultValue } of urlKeys) {
          if (!Object.prototype.hasOwnProperty.call(patch, patchKey)) continue
          const value = patch[patchKey as keyof typeof patch] as string | undefined
          const isDefault =
            value === undefined ||
            value === '' ||
            (defaultValue !== undefined && value === defaultValue)
          if (isDefault) next.delete(urlKey)
          else next.set(urlKey, String(value))
        }
        return next
      }, { replace: true })
    }
  }, [setSearchParams, setQ])

  const clearAll = useCallback(() => {
    setQ('')
    setLimit(ACTIONS_DEFAULT_LIMIT)
    setSearchParams(new URLSearchParams(), { replace: true })
  }, [setSearchParams, setQ])

  return { filter, setFilter, clearAll }
}
