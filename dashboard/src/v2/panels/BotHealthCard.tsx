import { useBotHealth } from '../hooks/useBotHealth'
import { DataPanel } from '../primitives/DataPanel'
import { Spinner } from '../primitives/Spinner'
import { Button } from '../ui/button'
import { timeAgo } from '../utils/timeAgo'

function formatUptime(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return '—'
  if (secs < 60) return `${Math.round(secs)}s`
  const m = Math.floor(secs / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  const mm = m % 60
  return mm ? `${h}h ${mm}m` : `${h}h`
}

export function BotHealthCard() {
  const { health, loading, error, refetch } = useBotHealth()

  if (loading && !health) {
    return (
      <DataPanel title="Service health">
        <Spinner label="Loading…" />
      </DataPanel>
    )
  }

  if (error || !health) {
    return (
      <DataPanel title="Service health">
        <div className="px-4 py-3 flex items-center gap-3 text-xs text-slate-300">
          <span className="text-red-300">Bot service unreachable.</span>
          <Button size="sm" variant="outline" onClick={refetch}>Refresh</Button>
        </div>
      </DataPanel>
    )
  }

  const staleInbound = health.lastInboundAt !== null && (Date.now() - health.lastInboundAt) > 60 * 60 * 1000
  const borderClass = !health.redisHealthy || staleInbound ? 'border-l-severity-crit' : 'border-l-severity-ok'

  return (
    <DataPanel title="Service health" className={`border-l-2 ${borderClass}`}>
      <div className="px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-300">
        <span><span className="text-slate-500">Uptime:</span> {formatUptime(health.uptime)}</span>
        <span className="text-slate-700">·</span>
        <span><span className="text-slate-500">Last inbound:</span> {timeAgo(health.lastInboundAt)}</span>
        <span className="text-slate-700">·</span>
        <span><span className="text-slate-500">Webhook:</span> <span className="font-mono text-[10px] truncate">{health.webhookUrl}</span></span>
        <span className="text-slate-700">·</span>
        <span><span className="text-slate-500">Redis:</span> {health.redisHealthy ? <span className="text-green-300">PONG</span> : <span className="text-red-300">down</span>}</span>
      </div>
    </DataPanel>
  )
}
