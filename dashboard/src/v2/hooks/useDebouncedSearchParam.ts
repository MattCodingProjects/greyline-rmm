import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

// Shared default debounce for free-text search params (the `q` field across routes).
export const Q_DEBOUNCE_MS = 300

/**
 * Reads/writes a URL search param with a debounced write.
 * Local state echoes the param immediately for snappy input UX; URL update
 * is debounced by `delayMs` so search keystrokes don't spam history.
 *
 * Returns [localValue, setter]. The setter updates local state immediately
 * and schedules a debounced URL write. External URL changes (back/forward
 * navigation) resync local state only when no pending write timer exists.
 */
export function useDebouncedSearchParam(
  key: string,
  delayMs = 300,
): [string, (next: string) => void] {
  const [searchParams, setSearchParams] = useSearchParams()
  const [local, setLocal] = useState<string>(searchParams.get(key) ?? '')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // External URL changes (back/forward navigation) → resync local state
  // only when no pending write is in flight (avoids clobbering in-progress input)
  useEffect(() => {
    const fromUrl = searchParams.get(key) ?? ''
    if (fromUrl !== local && timerRef.current === null) {
      setLocal(fromUrl)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  const setValue = useCallback((next: string) => {
    setLocal(next)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setSearchParams(prev => {
        const updated = new URLSearchParams(prev)
        if (next.length === 0) updated.delete(key)
        else updated.set(key, next)
        return updated
      }, { replace: true })
    }, delayMs)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setSearchParams, key, delayMs])

  return [local, setValue]
}
