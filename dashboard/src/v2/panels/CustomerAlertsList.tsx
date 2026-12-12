import { Link } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import { useAlerts } from '../hooks/useAlerts'
import { DataPanel } from '../primitives/DataPanel'
import { SeverityBadge } from '../primitives/SeverityBadge'
import { EmptyState } from '../primitives/EmptyState'

export function CustomerAlertsList({ companyId }: { companyId: string }) {
  const alerts = useAlerts({ companyId, unresolvedOnly: true })
  if (alerts.length === 0) {
    return (
      <DataPanel title="Open Alerts">
        <EmptyState
          icon={<CheckCircle2 size={28} strokeWidth={1.5} className="text-severity-ok" />}
          title="No open alerts for this customer."
        />
      </DataPanel>
    )
  }
  return (
    <DataPanel title="Open Alerts">
      <ul className="divide-y divide-white/5 font-mono text-xs">
        {alerts.map(a => {
          const sev = (a.severity ?? 'INFO') as 'CRITICAL' | 'WARNING' | 'INFO'
          return (
            <li key={a.id}>
              <Link to={`/alerts/${a.id}`} className="block px-3 py-2 hover:bg-white/5">
                <div className="flex items-center gap-2">
                  <SeverityBadge severity={sev} />
                  <span className="truncate">{String(a.type ?? 'alert')}</span>
                </div>
                {a.detail ? (
                  <div className="mt-1 text-[10px] text-slate-500 truncate">{String(a.detail)}</div>
                ) : null}
              </Link>
            </li>
          )
        })}
      </ul>
    </DataPanel>
  )
}
