import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '../../api'
import socket from '../../socket'

export type MetricPoint = {
  timestamp: number
  cpu: number
  ram: number
  disk: number
}

const MAX_POINTS = 100

function coercePoint(raw: any): MetricPoint {
  return {
    timestamp: Number(raw?.timestamp) || Date.now(),
    cpu:  Number(raw?.cpu)  || 0,
    ram:  Number(raw?.ram)  || 0,
    disk: Number(raw?.disk) || 0,
  }
}

export function useDeviceMetricsHistory(clientId: string): {
  points: MetricPoint[]
  loading: boolean
  error: Error | null
  refetch: () => Promise<void>
} {
  const [points, setPoints] = useState<MetricPoint[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)

  const clientIdRef = useRef(clientId)
  clientIdRef.current = clientId

  const refetch = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch(`/api/metrics/${encodeURIComponent(clientId)}/history`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      const arr = Array.isArray(data) ? data : []
      setPoints(arr.map(coercePoint).slice(-MAX_POINTS))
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
      const p = payload as { clientId?: string; cpu?: unknown; ram?: unknown; disk?: unknown }
      if (p?.clientId !== clientIdRef.current) return
      const point: MetricPoint = {
        timestamp: Date.now(),
        cpu:  Number(p.cpu)  || 0,
        ram:  Number(p.ram)  || 0,
        disk: Number(p.disk) || 0,
      }
      setPoints(prev => {
        const next = [...prev, point]
        return next.length > MAX_POINTS ? next.slice(next.length - MAX_POINTS) : next
      })
    }
    socket.on('health_update', handler)
    return () => { socket.off('health_update', handler) }
  }, [])

  return { points, loading, error, refetch }
}
