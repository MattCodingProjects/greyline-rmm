import { useCallback, useState } from 'react'
import { signedActionBody } from '../lib/operatorDispatch'
import { apiFetch } from '../../api'

export type ProcessRow = {
  pid: number
  name: string
}

// Parse list_processes stdout. Supports two formats:
//   1) macOS/Linux: whitespace, `PID COMM` (header) + rows like "  324 logd"
//   2) Windows:    CSV with quoted fields: "name","pid","session","session#","mem"
export function parseListProcesses(stdout: string): ProcessRow[] {
  if (!stdout) return []
  const lines = stdout.split(/\r?\n/).map(l => l.trimEnd()).filter(l => l.length > 0)
  if (lines.length === 0) return []

  const isCsv = lines[0].startsWith('"')
  const rows: ProcessRow[] = []

  if (isCsv) {
    for (const line of lines) {
      const cells = line.split(/","|^"|"$/).filter(s => s.length > 0)
      if (cells.length < 2) continue
      const pid = Number(cells[1])
      const name = cells[0]
      if (!Number.isFinite(pid)) continue
      rows.push({ pid, name })
    }
  } else {
    for (const line of lines) {
      const trimmed = line.trim()
      const firstSpace = trimmed.indexOf(' ')
      if (firstSpace === -1) continue
      const pidStr = trimmed.slice(0, firstSpace).trim()
      const name = trimmed.slice(firstSpace + 1).trim()
      const pid = Number(pidStr)
      if (!Number.isFinite(pid)) continue
      if (name.length === 0) continue
      rows.push({ pid, name })
    }
  }

  rows.sort((a, b) => a.name.localeCompare(b.name))
  return rows
}

export function useDeviceProcesses(clientId: string): {
  processes: ProcessRow[] | null
  loading: boolean
  error: Error | null
  refetch: () => Promise<void>
  kill: (pid: number, name: string) => Promise<void>
} {
  const [processes, setProcesses] = useState<ProcessRow[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<Error | null>(null)

  const refetch = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/actions/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(await signedActionBody(clientId, 'list_processes', {}, { wait: true })),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      if (data?.status !== 'success') {
        throw new Error(data?.stderr || 'list_processes failed')
      }
      setProcesses(parseListProcesses(String(data.stdout ?? '')))
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setLoading(false)
    }
  }, [clientId])

  const kill = useCallback(async (pid: number, name: string) => {
    const res = await apiFetch('/api/actions/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(await signedActionBody(clientId, 'kill_process', { pid, name }, { wait: true })),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    if (data?.status !== 'success') {
      throw new Error(data?.stderr || 'kill_process failed')
    }
    await refetch()
  }, [clientId, refetch])

  return { processes, loading, error, refetch, kill }
}
