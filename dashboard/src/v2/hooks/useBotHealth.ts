import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../api'

export type BotHealth = {
  uptime: number
  lastInboundAt: number | null
  webhookUrl: string
  redisHealthy: boolean
}

export function useBotHealth(): {
  health: BotHealth | null
  loading: boolean
  error: Error | null
  refetch: () => Promise<void>
} {
  const [health, setHealth] = useState<BotHealth | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)

  const refetch = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/bot/health')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setHealth(data)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
      setHealth(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { refetch() }, [refetch])

  return { health, loading, error, refetch }
}
