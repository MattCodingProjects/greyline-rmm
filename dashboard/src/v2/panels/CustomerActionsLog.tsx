import { useEffect, useState } from 'react'
import { apiFetch } from '../../api'
import socket from '../../socket'
import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'
import { Spinner } from '../primitives/Spinner'
import { StatusDot } from '../primitives/StatusDot'
import { useFleet } from '../providers/FleetProvider'
import { timeAgo } from '../utils/timeAgo'

type ActionRecord = {
  id: string
  clientId: string
  type: string
  status: 'pending' | 'success' | 'failed' | 'timeout' | string
  exitCode?: number
  dispatchedAt: number
  dispatchedBy?: string
  completedAt?: number
}

function severityFor(a: ActionRecord): 'ok' | 'crit' | 'warn' | 'idle' {
  if (a.status === 'success') return 'ok'
  if (a.status === 'failed' || a.status === 'timeout') return 'crit'
  if (a.status === 'pending') return 'idle'
  return 'warn'
}

export function CustomerActionsLog({ companyId }: { companyId: string }) {
  const [actions, setActions] = useState<ActionRecord[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const { state } = useFleet()

  useEffect(() => {
    let cancelled = false

    async function fetchActions() {
      try {
        const r = await apiFetch(`/api/actions/recent?companyId=${encodeURIComponent(companyId)}&limit=20`)
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        const data = await r.json()
        if (!cancelled) setActions(Array.isArray(data) ? data : [])
      } catch (e) {
        if (!cancelled) setErr((e as Error).message)
      }
    }

    fetchActions()

    // Re-fetch when an action_result event fires (anywhere — we'll filter
    // server-side via companyId on the refetch).
    const onResult = () => fetchActions()
    socket.on('action_result', onResult)

    return () => {
      cancelled = true
      socket.off('action_result', onResult)
    }
  }, [companyId])

  if (err) {
    return (
      <DataPanel title="Recent Actions">
        <EmptyState title="Couldn't load action history." hint={err} />
      </DataPanel>
    )
  }

  if (actions === null) {
    return (
      <DataPanel title="Recent Actions">
        <Spinner label="Loading actions…" />
      </DataPanel>
    )
  }

  if (actions.length === 0) {
    return (
      <DataPanel title="Recent Actions">
        <EmptyState title="No actions yet for this customer." />
      </DataPanel>
    )
  }

  return (
    <DataPanel title="Recent Actions">
      <ul className="divide-y divide-white/5 font-mono text-xs">
        {actions.map(a => {
          const client = state.clients.find(c => c.id === a.clientId)
          return (
            <li key={a.id} className="px-3 py-2 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <StatusDot severity={severityFor(a)} pulse={a.status === 'pending'} />
                <span className="text-slate-200 truncate">{a.type}</span>
                <span className="text-slate-600 truncate">
                  {client?.name ? String(client.name) : a.clientId}
                </span>
              </div>
              <div className="flex items-center gap-3 flex-shrink-0 text-[10px] text-slate-500">
                <span>{a.dispatchedBy || '—'}</span>
                <span>{timeAgo(a.dispatchedAt)}</span>
              </div>
            </li>
          )
        })}
      </ul>
    </DataPanel>
  )
}
