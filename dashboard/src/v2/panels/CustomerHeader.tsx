import { useFleet } from '../providers/FleetProvider'
import { GlowCard } from '../primitives/GlowCard'
import { StatusDot } from '../primitives/StatusDot'
import { Num } from '../primitives/Number'
import { useCompany } from '../hooks/useClient'
import { useAlerts } from '../hooks/useAlerts'

export function CustomerHeader({ slug }: { slug: string }) {
  const company = useCompany(slug)
  const { state } = useFleet()
  const devices = state.clients.filter(c => c.companyId === slug)
  const online = devices.filter(c => c.status === 'online').length
  const openAlerts = useAlerts({ companyId: slug, unresolvedOnly: true })
  const worst = openAlerts.some(a => a.severity === 'CRITICAL')
    ? 'crit'
    : openAlerts.some(a => a.severity === 'WARNING')
      ? 'warn'
      : 'ok'

  return (
    <GlowCard tone={worst} className="p-6 flex items-center justify-between">
      <div>
        <div className="text-[10px] uppercase tracking-[2px] text-slate-500">Customer</div>
        <div className="text-2xl font-semibold mt-1">{String(company?.name ?? slug)}</div>
      </div>
      <div className="flex items-center gap-8">
        <div className="text-right">
          <div className="text-3xl font-semibold">
            <Num value={devices.length} />
          </div>
          <div className="text-[10px] uppercase tracking-[1.5px] text-slate-500 mt-1">
            devices · {online} online
          </div>
        </div>
        <StatusDot severity={worst} pulse={worst === 'crit'} className="w-3 h-3" />
      </div>
    </GlowCard>
  )
}
