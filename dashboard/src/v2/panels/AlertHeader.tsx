import { GlowCard } from '../primitives/GlowCard'
import { SeverityBadge } from '../primitives/SeverityBadge'
import type { Alert } from '../providers/fleetReducer'

export function AlertHeader({ alert }: { alert: Alert }) {
  const sev = (alert.severity ?? 'INFO') as 'CRITICAL' | 'WARNING' | 'INFO'
  const tone = sev === 'CRITICAL' ? 'crit' : sev === 'WARNING' ? 'warn' : 'neutral'
  return (
    <GlowCard tone={tone} className="p-6">
      <div className="flex items-center gap-3">
        <SeverityBadge severity={sev} />
        <div className="text-xl font-semibold">{String(alert.type ?? 'alert')}</div>
      </div>
      {alert.detail ? (
        <div className="mt-3 text-sm text-slate-400 font-mono">{String(alert.detail)}</div>
      ) : null}
      <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-4 text-[10px] uppercase tracking-[1.5px]">
        <div>
          <div className="text-slate-500">Client</div>
          <div className="text-slate-200 mt-1 font-mono normal-case tracking-normal">
            {String(alert.clientName ?? alert.clientId ?? alert.client_id ?? '—')}
          </div>
        </div>
        <div>
          <div className="text-slate-500">Status</div>
          <div className="text-slate-200 mt-1 normal-case tracking-normal">
            {alert.resolved ? 'Resolved' : 'Open'}
          </div>
        </div>
        <div>
          <div className="text-slate-500">When</div>
          <div className="text-slate-200 mt-1 normal-case tracking-normal">
            {alert.timestamp ? new Date(String(alert.timestamp)).toLocaleString() : '—'}
          </div>
        </div>
        <div>
          <div className="text-slate-500">ID</div>
          <div className="text-slate-200 mt-1 font-mono normal-case tracking-normal">
            #{String(alert.id)}
          </div>
        </div>
      </div>
    </GlowCard>
  )
}
