import { Area, AreaChart, ResponsiveContainer } from 'recharts'

type Props = {
  label: 'CPU' | 'RAM' | 'DISK'
  value: number | null
  color: string
  history: number[]
}

export function MetricCard({ label, value, color, history }: Props) {
  const display = value === null || !Number.isFinite(value)
    ? '—'
    : `${Math.round(value)}%`

  const chartData = history.map((v, i) => ({ i, v }))

  return (
    <div className="rounded-lg border border-white/10 bg-black/30 px-5 py-4">
      <div className="text-[10px] uppercase tracking-wider text-slate-500">{label}</div>
      <div
        data-test="metric-value"
        className="text-2xl font-semibold mt-1"
        style={{ color }}
      >
        {display}
      </div>
      <div className="mt-3" style={{ height: 40 }}>
        {history.length >= 2 ? (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id={`grad-${label}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%"   stopColor={color} stopOpacity={0.25} />
                  <stop offset="100%" stopColor={color} stopOpacity={0} />
                </linearGradient>
              </defs>
              <Area
                type="monotone"
                dataKey="v"
                stroke={color}
                fill={`url(#grad-${label})`}
                strokeWidth={1.5}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <p className="text-[10px] text-slate-600">No data yet</p>
        )}
      </div>
    </div>
  )
}
