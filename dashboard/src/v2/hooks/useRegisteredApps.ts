import { useEffect, useState } from 'react'
import { apiFetch } from '../../api'

export type RegisteredApp = { key: string; name: string }

let _cache: RegisteredApp[] | null = null

export function useRegisteredApps() {
  const [apps, setApps] = useState<RegisteredApp[]>(_cache ?? [])
  const [loading, setLoading] = useState(_cache === null)

  useEffect(() => {
    if (_cache !== null) return
    let alive = true
    ;(async () => {
      try {
        const res = await apiFetch('/api/actions/registered-apps', { method: 'GET' })
        const data = res.ok ? await res.json() : []
        _cache = Array.isArray(data) ? data : []
      } catch {
        _cache = []
      }
      if (alive) { setApps(_cache); setLoading(false) }
    })()
    return () => { alive = false }
  }, [])

  return { apps, loading }
}

// test-only: reset module cache
export function _resetRegisteredAppsCache() { _cache = null }
