import { Link } from 'react-router-dom'
import { Building2 } from 'lucide-react'
import { useCompanies } from '../hooks/useCompanies'
import { useFleet } from '../providers/FleetProvider'
import { GlowCard } from '../primitives/GlowCard'
import { StatusDot } from '../primitives/StatusDot'
import { EmptyState } from '../primitives/EmptyState'

export function CustomerRoster() {
  const companies = useCompanies()
  const { state } = useFleet()

  if (companies.length === 0) {
    return (
      <GlowCard className="p-6">
        <EmptyState
          icon={<Building2 size={28} strokeWidth={1.5} />}
          title="No customers connected."
          hint="Run the installer on a device to enroll your first customer."
        />
      </GlowCard>
    )
  }

  return (
    <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
      {companies.map(c => {
        const deviceCount = state.clients.filter(cl => cl.companyId === c.id).length
        const tone = c._worstSeverity === 'CRITICAL'
          ? 'crit'
          : c._worstSeverity === 'WARNING'
            ? 'warn'
            : 'ok'
        const sev = c._worstSeverity === 'CRITICAL'
          ? 'crit'
          : c._worstSeverity === 'WARNING'
            ? 'warn'
            : 'ok'

        return (
          <Link key={c.id} to={`/customers/${c.id}`}>
            <GlowCard tone={tone} className="p-4 hover:bg-white/[0.05] transition-colors">
              <div className="flex items-start justify-between">
                <div className="min-w-0">
                  <div className="font-medium text-sm truncate">{String(c.name ?? c.id)}</div>
                  <div className="text-[10px] text-slate-500 mt-1">
                    {deviceCount} device{deviceCount === 1 ? '' : 's'}
                  </div>
                </div>
                <StatusDot severity={sev} pulse={sev === 'crit'} />
              </div>
            </GlowCard>
          </Link>
        )
      })}
    </div>
  )
}
