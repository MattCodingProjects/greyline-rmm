import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../api'
import socket from '../../socket'

export type AggregateDevice = {
  clientId: string
  version: string
  outdated: boolean
  latestVersion: string | null
}

export type AggregateRow = {
  name: string
  versions: string[]
  devices: AggregateDevice[]
}

export function useInstalledAppsAggregate(): {
  apps: AggregateRow[]
  loading: boolean
  error: Error | null
  refetch: () => Promise<void>
} {
  const [apps, setApps] = useState<AggregateRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)

  const refetch = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/installed-apps/aggregate')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setApps(Array.isArray(data) ? data : [])
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { refetch() }, [refetch])

  useEffect(() => {
    const handler = (payload: unknown) => {
      const p = payload as { type?: string }
      if (p?.type === 'list_installed_apps') {
        refetch()
      }
    }
    socket.on('action_result', handler)
    return () => { socket.off('action_result', handler) }
  }, [refetch])

  return { apps, loading, error, refetch }
}
