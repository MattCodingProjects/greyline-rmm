import { useNavigate } from 'react-router-dom'
import { useFleet } from '../providers/FleetProvider'
import { SeverityBadge } from '../primitives/SeverityBadge'
import { Button } from '../ui/button'
import type { Alert } from '../providers/fleetReducer'
import { timeAgo } from '../utils/timeAgo'

function alertClientId(a: Alert): string | undefined {
  return (a.clientId as string | undefined) ?? (a.client_id as string | undefined)
}

export function AlertRow({
  alert,
  selected,
  onToggleSelect,
  onResolve,
}: {
  alert: Alert
  selected: boolean
  onToggleSelect: (id: Alert['id']) => void
  onResolve: (id: Alert['id']) => void
}) {
  const navigate = useNavigate()
  const { state } = useFleet()
  const sev = (alert.severity ?? 'INFO') as 'CRITICAL' | 'WARNING' | 'INFO'

  const borderTone = {
    CRITICAL: 'border-severity-crit',
    WARNING:  'border-severity-warn',
    INFO:     'border-severity-idle',
  }[sev]

  const clientId = alertClientId(alert)
  const client = clientId ? state.clients.find(c => c.id === clientId) : null
  const company = client?.companyId
    ? state.companies.find(c => c.id === client.companyId)
    : null

  function navigateToDetail() {
    navigate(`/alerts/${alert.id}`)
  }

  return (
    <li className={`pl-3 border-l-2 ${borderTone}`}>
      <div className="flex items-center gap-3 px-3 py-2 hover:bg-white/5 transition-colors">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggleSelect(alert.id)}
          onClick={e => e.stopPropagation()}
          className="w-3.5 h-3.5 rounded border-white/20 bg-white/5 accent-accent cursor-pointer"
          aria-label={`Select alert ${alert.id}`}
        />

        <button
          type="button"
          onClick={navigateToDetail}
          className="flex-1 flex items-center gap-3 text-left min-w-0"
        >
          <SeverityBadge severity={sev} />
          <span className="font-mono text-xs text-slate-300 truncate">
            {String(alert.type ?? 'alert')}
          </span>
          <span className="font-mono text-[10px] text-slate-500 truncate">
            {client?.name ? String(client.name) : clientId ?? '—'}
          </span>
          <span className="font-mono text-[10px] text-slate-600 truncate">
            {company?.name ? String(company.name) : ''}
          </span>
          <span className="font-mono text-[10px] text-slate-600 ml-auto flex-shrink-0">
            {timeAgo(alert.timestamp)}
          </span>
        </button>

        {alert.resolved ? (
          <span className="text-[10px] text-slate-600 px-2 flex-shrink-0">✓ resolved</span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            onClick={e => { e.stopPropagation(); onResolve(alert.id) }}
            className="text-xs flex-shrink-0"
          >
            Resolve
          </Button>
        )}
      </div>
    </li>
  )
}
