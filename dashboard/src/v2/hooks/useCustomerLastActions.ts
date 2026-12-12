import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../../api'
import { useFleet } from '../providers/FleetProvider'

type ActionRow = {
  id: string
  clientId: string
  dispatchedAt: number
}

export function useCustomerLastActions(): {
  lastActionByCompanyId: Record<string, number>
  loading: boolean
  error: Error | null
  refetch: () => Promise<void>
} {
  const { state } = useFleet()
  const [actions, setActions] = useState<ActionRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)

  const refetch = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/actions/recent?limit=200')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setActions(Array.isArray(data) ? data : [])
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { refetch() }, [refetch])

  const lastActionByCompanyId = useMemo(() => {
    const clientToCompany: Record<string, string> = {}
    for (const c of state.clients) {
      if (c.companyId) clientToCompany[c.id] = c.companyId
    }
    const out: Record<string, number> = {}
    for (const a of actions) {
      const companyId = clientToCompany[a.clientId]
      if (!companyId) continue
      const ts = typeof a.dispatchedAt === 'number' ? a.dispatchedAt : Number(a.dispatchedAt)
      if (!Number.isFinite(ts)) continue
      if (out[companyId] === undefined || ts > out[companyId]) {
        out[companyId] = ts
      }
    }
    return out
  }, [actions, state.clients])

  return { lastActionByCompanyId, loading, error, refetch }
}
