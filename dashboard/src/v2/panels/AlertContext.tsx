import { DataPanel } from '../primitives/DataPanel'
import { Num } from '../primitives/Number'
import { useLiveMetrics } from '../hooks/useLiveMetrics'
import { useClient } from '../hooks/useClient'
import type { Alert } from '../providers/fleetReducer'

function alertClientId(a: Alert): string | undefined {
  return (a.clientId as string | undefined) ?? (a.client_id as string | undefined)
}

export function AlertContext({ alert }: { alert: Alert }) {
  const clientId = alertClientId(alert)
  const client = useClient(clientId)
  const metrics = useLiveMetrics(clientId)

  return (
    <DataPanel title="Context">
      <div className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
        <div>
          <div className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Device</div>
          <div className="mt-1 font-mono">{client?.name ? String(client.name) : '(unknown)'}</div>
          <div className="text-[10px] text-slate-500 mt-1">{String(client?.os ?? 'unknown OS')}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Live (now)</div>
          {metrics ? (
            <div className="mt-1 space-y-0.5">
              <div>CPU <Num value={Math.round(Number(metrics.cpu) || 0)} />%</div>
              <div>RAM <Num value={Math.round(Number(metrics.ram) || 0)} />%</div>
              <div>Disk <Num value={Math.round(Number(metrics.disk) || 0)} />%</div>
            </div>
          ) : (
            <div className="mt-1 text-slate-500">no live metrics</div>
          )}
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Status</div>
          <div className="mt-1">{client?.status === 'online' ? 'Connected' : 'Disconnected'}</div>
        </div>
      </div>
    </DataPanel>
  )
}
