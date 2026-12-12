function metricColors(value) {
  const n = parseFloat(value) || 0
  if (n >= 90) return { top: 'border-t-red-500',    text: 'text-red-400',    bar: 'bg-red-500'    }
  if (n >= 70) return { top: 'border-t-amber-500',  text: 'text-amber-400',  bar: 'bg-amber-500'  }
  return           { top: 'border-t-emerald-500', text: 'text-emerald-400', bar: 'bg-emerald-500' }
}

function formatUptime(seconds) {
  if (!seconds) return null
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d > 0) return { main: `${d}d ${h}h`, sub: `${m}m` }
  if (h > 0) return { main: `${h}h`,       sub: `${m}m` }
  return             { main: `${m}m`,       sub: null    }
}

function MetricCard({ label, value }) {
  const num = parseFloat(value) || 0
  const { top, text, bar } = metricColors(num)
  return (
    <div className={`bg-brand-panel border border-brand-border border-t-2 ${top} rounded-md p-3`}>
      <p className="text-[8px] tracking-[1.5px] text-slate-500 uppercase mb-2">{label}</p>
      <p className={`text-3xl font-bold tabular-nums leading-none mb-2 ${text}`}>
        {num.toFixed(0)}<span className="text-sm font-normal text-slate-600 ml-0.5">%</span>
      </p>
      <div className="h-0.5 bg-slate-800 rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${bar}`} style={{ width: `${Math.min(num, 100)}%` }} />
      </div>
    </div>
  )
}

export default function HealthGauges({ metrics }) {
  if (!metrics) {
    return (
      <div className="flex items-center justify-center h-24 text-slate-600 text-sm">
        Waiting for health data...
      </div>
    )
  }

  const uptime = formatUptime(metrics.uptime)

  return (
    <div className="grid grid-cols-4 gap-3">
      <MetricCard label="CPU"  value={metrics.cpu}  />
      <MetricCard label="RAM"  value={metrics.ram}  />
      <MetricCard label="Disk" value={metrics.disk} />
      <div className="bg-brand-panel border border-brand-border border-t-2 border-t-brand-border rounded-md p-3">
        <p className="text-[8px] tracking-[1.5px] text-slate-500 uppercase mb-2">Uptime</p>
        {uptime ? (
          <>
            <p className="text-2xl font-bold tabular-nums text-slate-200 leading-none">{uptime.main}</p>
            {uptime.sub && <p className="text-xs text-slate-500 mt-1">{uptime.sub}</p>}
          </>
        ) : (
          <p className="text-slate-600 text-sm">—</p>
        )}
      </div>
    </div>
  )
}
