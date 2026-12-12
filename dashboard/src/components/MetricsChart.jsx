import { useState, useEffect } from 'react'
import { apiFetch } from '../api'
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer
} from 'recharts'

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

const LINES = [
  { key: 'cpu',  label: 'CPU',  color: '#ef4444' },
  { key: 'ram',  label: 'RAM',  color: '#f59e0b' },
  { key: 'disk', label: 'Disk', color: '#10b981' },
]

export default function MetricsChart({ clientId }) {
  const [history, setHistory] = useState([])
  const [visible, setVisible] = useState({ cpu: true, ram: true, disk: true })
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!clientId) return
    setLoading(true)
    apiFetch(`/api/metrics/${clientId}/history`)
      .then(r => r.json())
      .then(data => {
        setHistory(data.map(m => ({
          ...m,
          cpu:  parseFloat(m.cpu)  || 0,
          ram:  parseFloat(m.ram)  || 0,
          disk: parseFloat(m.disk) || 0,
          time: formatTime(m.timestamp),
        })))
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [clientId])

  if (loading) {
    return <div className="text-xs text-slate-600 py-4 text-center">Loading history...</div>
  }

  if (history.length < 2) {
    return <div className="text-xs text-slate-600 py-4 text-center">Not enough data yet — check back in a minute</div>
  }

  return (
    <div>
      {/* Toggle buttons */}
      <div className="flex gap-2 mb-4">
        {LINES.map(({ key, label, color }) => (
          <button
            key={key}
            onClick={() => setVisible(v => ({ ...v, [key]: !v[key] }))}
            className={`flex items-center gap-1.5 text-xs rounded px-2 py-1 border transition-opacity ${
              visible[key] ? 'opacity-100' : 'opacity-40'
            }`}
            style={{ borderColor: color, color }}
          >
            <span className="w-2 h-2 rounded-full" style={{ background: color }} />
            {label}
          </button>
        ))}
      </div>

      <ResponsiveContainer width="100%" height={200}>
        <AreaChart data={history} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
          <defs>
            {LINES.map(({ key, color }) => (
              <linearGradient key={key} id={`grad-${key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%"  stopColor={color} stopOpacity={0.3} />
                <stop offset="95%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
          <XAxis
            dataKey="time"
            tick={{ fill: '#64748b', fontSize: 10 }}
            tickLine={false}
            axisLine={false}
            interval="preserveStartEnd"
          />
          <YAxis
            domain={[0, 100]}
            tick={{ fill: '#64748b', fontSize: 10 }}
            tickLine={false}
            axisLine={false}
            tickFormatter={v => `${v}%`}
          />
          <Tooltip
            contentStyle={{ background: '#1a1d25', border: '1px solid #2a2f3d', borderRadius: 6, fontSize: 12 }}
            labelStyle={{ color: '#94a3b8' }}
            formatter={(val, name) => [`${val.toFixed(1)}%`, name.toUpperCase()]}
          />
          {LINES.map(({ key, color }) => visible[key] && (
            <Area
              key={key}
              type="monotone"
              dataKey={key}
              stroke={color}
              strokeWidth={1.5}
              fill={`url(#grad-${key})`}
              dot={false}
              activeDot={{ r: 3 }}
              name={key}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
