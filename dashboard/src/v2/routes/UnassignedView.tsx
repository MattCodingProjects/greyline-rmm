import { Link } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import { useFleet } from '../providers/FleetProvider'
import { selectUnassignedDevices } from '../hooks/selectors'
import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'
import { DeviceCustomerControl } from '../panels/DeviceCustomerControl'

export function UnassignedView() {
  const { state } = useFleet()
  const devices = selectUnassignedDevices(state)

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      <h1 className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Unassigned devices</h1>
      <DataPanel title={`${devices.length} unassigned`}>
        {devices.length === 0 ? (
          <EmptyState icon={<CheckCircle2 size={28} strokeWidth={1.5} className="text-severity-ok" />} title="All devices are assigned." hint="New devices appear here until you assign them to a customer." />
        ) : (
          <div className="divide-y divide-white/5">
            {devices.map(c => (
              <div key={c.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <Link to={`/devices/${c.id}`} className="font-mono text-xs hover:underline">{String(c.name ?? c.id)}</Link>
                  <div className="text-[10px] text-slate-500">
                    {String(c.os ?? 'unknown')}{c.ownerName ? ` · ${String(c.ownerName)}` : ''}
                  </div>
                </div>
                <DeviceCustomerControl client={c} companies={state.companies} />
              </div>
            ))}
          </div>
        )}
      </DataPanel>
    </div>
  )
}
