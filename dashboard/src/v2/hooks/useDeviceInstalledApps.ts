import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../api'
import socket from '../../socket'

export type DeviceAppRow = {
  name: string
  version: string
  outdated: boolean
  latestVersion: string | null
}

export function useDeviceInstalledApps(clientId: string): {
  apps: DeviceAppRow[]
  collectedAt: number | null
  loading: boolean
  error: Error | null
  refetch: () => Promise<void>
} {
  const [apps, setApps] = useState<DeviceAppRow[]>([])
  const [collectedAt, setCollectedAt] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)

  const refetch = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch(`/api/installed-apps/client/${clientId}`)
      if (res.status === 404) {
        setApps([])
        setCollectedAt(null)
        setError(null)
        return
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setApps(Array.isArray(data.apps) ? data.apps : [])
      setCollectedAt(typeof data.collectedAt === 'number' ? data.collectedAt : null)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setLoading(false)
    }
  }, [clientId])

  useEffect(() => { refetch() }, [refetch])

  useEffect(() => {
    const handler = (payload: unknown) => {
      const p = payload as { clientId?: string; type?: string }
      if (p?.type === 'list_installed_apps' && p?.clientId === clientId) {
        refetch()
      }
    }
    socket.on('action_result', handler)
    return () => { socket.off('action_result', handler) }
  }, [clientId, refetch])

  return { apps, collectedAt, loading, error, refetch }
}
