import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../api'

export type VolumeCounters = {
  today:   { inbound: number; outbound: number; escalated: number }
  last24h: { inbound: number; outbound: number; escalated: number }
}

export function useBotVolume(refreshMs: number = 30_000): {
  volume: VolumeCounters | null
  loading: boolean
  error: Error | null
  refetch: () => Promise<void>
} {
  const [volume, setVolume] = useState<VolumeCounters | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)

  const refetch = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/bot/volume')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setVolume(await res.json())
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { refetch() }, [refetch])

  useEffect(() => {
    if (!Number.isFinite(refreshMs) || refreshMs <= 0) return
    const id = setInterval(() => { refetch() }, refreshMs)
    return () => clearInterval(id)
  }, [refreshMs, refetch])

  return { volume, loading, error, refetch }
}
