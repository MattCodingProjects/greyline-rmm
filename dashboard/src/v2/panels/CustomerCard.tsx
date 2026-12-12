import { Link } from 'react-router-dom'
import type { CustomerHealth } from '../hooks/selectors'
import { timeAgo } from '../utils/timeAgo'

type Props = {
  customer: CustomerHealth & { lastActionAt?: number }
}

const BORDER_BY_SEVERITY = {
  CRITICAL: 'border-severity-crit',
  WARNING:  'border-severity-warn',
  INFO:     'border-severity-idle',
} as const

const DOT_BY_SEVERITY = {
  CRITICAL: 'bg-severity-crit animate-pulse',
  WARNING:  'bg-severity-warn',
  INFO:     'bg-severity-idle',
} as const

export function CustomerCard({ customer }: Props) {
  const { id, name, worstSeverity, alertCounts, totalDevices, onlineDevices, lastActionAt } = customer

  const border = worstSeverity === null
    ? 'border-severity-ok'
    : BORDER_BY_SEVERITY[worstSeverity] ?? 'border-severity-warn'

  const dot = worstSeverity === null
    ? 'bg-severity-ok'
    : DOT_BY_SEVERITY[worstSeverity] ?? 'bg-severity-warn'

  const ratioPct = totalDevices === 0 ? 0 : Math.round((onlineDevices / totalDevices) * 100)
  const ratioColor = ratioPct === 100
    ? 'bg-severity-ok'
    : ratioPct === 0
      ? 'bg-severity-crit'
      : 'bg-severity-warn'

  const anyAlerts = alertCounts.CRITICAL > 0 || alertCounts.WARNING > 0 || alertCounts.INFO > 0

  return (
    <Link to={`/customers/${id}`} className="block">
      <div
        data-test="customer-card"
        className={`relative rounded-lg border border-white/10 bg-black/30 px-5 py-4 border-l-[3px] ${border} hover:bg-white/[0.05] transition-colors`}
      >
        <div className="flex items-start justify-between">
          <div className="font-medium text-base text-slate-100">{name}</div>
          <span className={`inline-block h-2 w-2 rounded-full ${dot}`} aria-hidden />
        </div>

        <div className="mt-3 flex items-center gap-3 text-sm text-slate-300">
          <span>{onlineDevices}/{totalDevices} devices</span>
          <span className="inline-block w-16 h-1 rounded-sm bg-white/10 overflow-hidden">
            <span className={`block h-1 ${ratioColor}`} style={{ width: `${ratioPct}%` }} />
          </span>
        </div>

        <div className="mt-2 text-xs">
          {anyAlerts ? (
            <span className="inline-flex gap-1.5">
              {alertCounts.CRITICAL > 0 ? (
                <span className="px-1.5 py-0.5 rounded bg-severity-crit/15 text-red-300 font-semibold tracking-wider uppercase text-[10px]">
                  {alertCounts.CRITICAL} CRIT
                </span>
              ) : null}
              {alertCounts.WARNING > 0 ? (
                <span className="px-1.5 py-0.5 rounded bg-severity-warn/15 text-yellow-300 font-semibold tracking-wider uppercase text-[10px]">
                  {alertCounts.WARNING} WARN
                </span>
              ) : null}
              {alertCounts.INFO > 0 ? (
                <span className="px-1.5 py-0.5 rounded bg-severity-idle/15 text-blue-300 font-semibold tracking-wider uppercase text-[10px]">
                  {alertCounts.INFO} INFO
                </span>
              ) : null}
            </span>
          ) : (
            <span className="text-slate-500">No open alerts</span>
          )}
        </div>

        <div className="mt-2 text-[10px] text-slate-600">
          last action {lastActionAt !== undefined ? timeAgo(lastActionAt) : '—'}
        </div>
      </div>
    </Link>
  )
}
