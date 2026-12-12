import { Link } from 'react-router-dom'
import { Laptop } from 'lucide-react'
import { useFleet } from '../providers/FleetProvider'
import { DataPanel } from '../primitives/DataPanel'
import { StatusDot } from '../primitives/StatusDot'
import { Num } from '../primitives/Number'
import { EmptyState } from '../primitives/EmptyState'

export function DeviceGrid({ companyId }: { companyId: string }) {
  const { state } = useFleet()
  const devices = state.clients.filter(c => c.companyId === companyId)

  if (devices.length === 0) {
    return (
      <DataPanel title="Devices">
        <EmptyState icon={<Laptop size={28} strokeWidth={1.5} />} title="No devices yet." hint="No agent has enrolled for this customer yet." />
      </DataPanel>
    )
  }

  return (
    <DataPanel title="Devices">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-px bg-white/5">
        {devices.map(c => {
          const m = state.liveMetrics[c.id]
          const sev = c.status === 'online' ? 'ok' : 'crit'
          return (
            <Link
              key={c.id}
              to={`/devices/${c.id}`}
              className="bg-brand-panel p-3 block hover:bg-white/[0.03] transition-colors"
            >
              <div className="flex items-center justify-between">
                <div className="font-mono text-xs truncate">{String(c.name ?? c.id)}</div>
                <StatusDot severity={sev} />
              </div>
              <div className="text-[10px] text-slate-500 mt-1">
                {String(c.os ?? 'unknown')} · {c.status === 'online' ? 'live' : 'offline'}
              </div>
              {c.ownerName ? (
                <div className="text-[10px] text-slate-400 mt-0.5 truncate">{String(c.ownerName)}</div>
              ) : null}
              {m ? (
                <div className="mt-3 grid grid-cols-3 gap-2 text-[10px]">
                  <div><Num value={Math.round(Number(m.cpu) || 0)} />% CPU</div>
                  <div><Num value={Math.round(Number(m.ram) || 0)} />% RAM</div>
                  <div><Num value={Math.round(Number(m.disk) || 0)} />% disk</div>
                </div>
              ) : null}
            </Link>
          )
        })}
      </div>
    </DataPanel>
  )
}
