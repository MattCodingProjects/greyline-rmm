import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { DataPanel } from '../primitives/DataPanel'
import { useDeviceProcesses } from '../hooks/useDeviceProcesses'
import type { Client } from '../providers/fleetReducer'

type Props = {
  clientId: string
  client: Client
}

export function DeviceProcesses({ clientId, client }: Props) {
  const { processes, loading, refetch, kill } = useDeviceProcesses(clientId)
  const [confirmingPid, setConfirmingPid] = useState<number | null>(null)
  const [killingPid, setKillingPid] = useState<number | null>(null)

  const isOnline = client.status === 'online'

  const handleKill = async (pid: number, name: string) => {
    setKillingPid(pid)
    try {
      await kill(pid, name)
      toast.success(`Killed ${name}`)
    } catch (e) {
      toast.error(`Kill failed: ${(e as Error).message}`)
    } finally {
      setKillingPid(null)
      setConfirmingPid(null)
    }
  }

  const RefreshButton = (
    <Button size="sm" variant="outline" onClick={refetch} disabled={loading || !isOnline}>
      {loading ? 'Loading…' : 'Refresh'}
    </Button>
  )

  let body
  if (!isOnline) {
    body = <div className="px-4 py-6 text-center text-xs text-slate-500">Device offline.</div>
  } else if (processes === null) {
    body = <div className="px-4 py-6 text-center text-xs text-slate-500">Press Refresh to load.</div>
  } else if (processes.length === 0) {
    body = <div className="px-4 py-6 text-center text-xs text-slate-500">No processes returned.</div>
  } else {
    body = (
      <table className="w-full text-xs">
        <thead>
          <tr className="text-[10px] uppercase tracking-wider text-slate-500">
            <th className="text-left px-4 py-2 w-20">PID</th>
            <th className="text-left px-4 py-2">Name</th>
            <th className="text-right px-4 py-2 w-32">Action</th>
          </tr>
        </thead>
        <tbody>
          {processes.map(p => (
            <tr key={p.pid} className="border-t border-white/5 hover:bg-white/[0.03] transition-colors">
              <td className="px-4 py-2 font-mono text-slate-400">{p.pid}</td>
              <td className="px-4 py-2 font-mono text-slate-200 truncate" title={p.name}>{p.name}</td>
              <td className="px-4 py-2 text-right">
                {confirmingPid === p.pid ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="text-[10px] text-slate-400">Kill {p.name}?</span>
                    <button
                      type="button"
                      onClick={() => handleKill(p.pid, p.name)}
                      disabled={killingPid === p.pid}
                      className="text-[10px] font-medium text-severity-crit underline"
                    >
                      {killingPid === p.pid ? 'Killing…' : 'Confirm'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingPid(null)}
                      disabled={killingPid === p.pid}
                      className="text-[10px] text-ink-muted underline"
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => setConfirmingPid(p.pid)}>
                    Kill
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    )
  }

  return (
    <DataPanel title="Running processes">
      <div className="flex justify-end px-4 py-2 border-b border-white/5">{RefreshButton}</div>
      {body}
    </DataPanel>
  )
}
