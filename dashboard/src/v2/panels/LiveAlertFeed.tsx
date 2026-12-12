import { Link } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import { useAlerts } from '../hooks/useAlerts'
import { DataPanel } from '../primitives/DataPanel'
import { SeverityBadge } from '../primitives/SeverityBadge'
import { EmptyState } from '../primitives/EmptyState'

function alertClientId(a: any): string | undefined {
  return a.clientId ?? a.client_id
}

export function LiveAlertFeed() {
  const alerts = useAlerts({ unresolvedOnly: true, limit: 10 })

  if (alerts.length === 0) {
    return (
      <DataPanel title="Live Alerts">
        <EmptyState
          icon={<CheckCircle2 size={28} strokeWidth={1.5} className="text-severity-ok" />}
          title="Fleet is quiet."
          hint="No open alerts right now."
        />
      </DataPanel>
    )
  }

  return (
    <DataPanel title="Live Alerts">
      <ul className="divide-y divide-white/5 font-mono text-xs">
        {alerts.map(a => {
          const sev = (a.severity ?? 'INFO') as 'CRITICAL' | 'WARNING' | 'INFO'
          const borderTone = {
            CRITICAL: 'border-severity-crit',
            WARNING:  'border-severity-warn',
            INFO:     'border-severity-idle',
          }[sev]
          return (
            <li key={a.id} className={`pl-3 border-l-2 ${borderTone}`}>
              <Link
                to={`/alerts/${a.id}`}
                className="block px-3 py-2 hover:bg-white/5 transition-colors"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 min-w-0">
                    <SeverityBadge severity={sev} />
                    <span className="truncate text-slate-300">
                      {String(a.type ?? 'alert')}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-600 flex-shrink-0">
                    {a.clientName ? String(a.clientName) : alertClientId(a) ?? ''}
                  </span>
                </div>
                {a.detail ? (
                  <div className="mt-1 text-[10px] text-slate-500 truncate">
                    {String(a.detail)}
                  </div>
                ) : null}
              </Link>
            </li>
          )
        })}
      </ul>
    </DataPanel>
  )
}
