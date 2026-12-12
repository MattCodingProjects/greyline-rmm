import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../api'
import socket from '../../socket'
import type { ActionsFilter } from './useUrlFilters'

export type ActionRecord = {
  id: string
  clientId: string
  type: string
  payload?: Record<string, unknown>
  status: 'pending' | 'success' | 'failed' | 'timeout'
  dispatchedAt: number
  dispatchedBy?: string
  completedAt?: number
  exitCode?: number
  stdout?: string
  stderr?: string
}

function buildQuery(filter: ActionsFilter): string {
  const sp = new URLSearchParams()
  if (filter.status)              sp.set('status', filter.status)
  if (filter.type)                sp.set('type', filter.type)
  if (filter.companyId)           sp.set('companyId', filter.companyId)
  if (filter.clientId)            sp.set('clientId', filter.clientId)
  if (filter.since !== undefined) sp.set('since', String(filter.since))
  if (filter.q)                   sp.set('q', filter.q)
  sp.set('limit', String(filter.limit))
  return sp.toString()
}

export function useActions(filter: ActionsFilter): {
  actions: ActionRecord[]
  loading: boolean
  error: Error | null
  refetch: () => Promise<void>
} {
  const [actions, setActions] = useState<ActionRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)

  // JSON.stringify gives us a deep-compare-by-value dep
  const filterKey = JSON.stringify(filter)

  const refetch = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch(`/api/actions/recent?${buildQuery(filter)}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setActions(Array.isArray(data) ? data : [])
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setLoading(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey])

  useEffect(() => { refetch() }, [refetch])

  useEffect(() => {
    const handler = () => { refetch() }
    socket.on('action_result', handler)
    return () => { socket.off('action_result', handler) }
  }, [refetch])

  return { actions, loading, error, refetch }
}
