import { useBotVolume } from '../hooks/useBotVolume'

const CARDS = [
  { key: 'inbound',   label: 'Inbound',   color: '#60a5fa' },
  { key: 'outbound',  label: 'Outbound',  color: '#4ade80' },
  { key: 'escalated', label: 'Escalated', color: '#f59e0b' },
] as const

export function BotVolumeCard() {
  const { volume } = useBotVolume()

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
      {CARDS.map(c => {
        const today   = volume ? volume.today[c.key] : null
        const last24h = volume ? volume.last24h[c.key] : null
        return (
          <div key={c.key} className="rounded-lg border border-white/10 bg-black/30 px-5 py-4">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">{c.label}</div>
            <div className="text-2xl font-semibold mt-1" style={{ color: c.color }}>
              {today === null ? '—' : today}
            </div>
            <div className="text-[10px] text-slate-600 mt-1">
              today · {last24h === null ? '—' : `${last24h} in 24h`}
            </div>
          </div>
        )
      })}
    </div>
  )
}
