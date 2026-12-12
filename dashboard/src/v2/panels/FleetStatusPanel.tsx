import { useFleetSummary } from '../hooks/useFleetSummary'
import { GlowCard } from '../primitives/GlowCard'
import { Num } from '../primitives/Number'
import { theme } from '../theme'

function Stat({
  label, value, glowColor, tone,
}: {
  label: string
  value: number
  glowColor: string
  tone: 'ok' | 'warn' | 'crit' | 'neutral'
}) {
  return (
    <GlowCard tone={tone} className="flex-1 p-5">
      <div className="text-3xl font-semibold leading-none">
        <Num value={value} glow glowColor={glowColor} />
      </div>
      <div className="mt-2 text-[10px] uppercase tracking-[1.5px] text-slate-500">{label}</div>
    </GlowCard>
  )
}

export function FleetStatusPanel() {
  const { online, degraded, offline } = useFleetSummary()
  return (
    <div className="flex gap-4">
      <Stat label="Online" value={online} glowColor={theme.severity.ok} tone="ok" />
      <Stat label="Degraded" value={degraded} glowColor={theme.severity.warn} tone="warn" />
      <Stat label="Offline" value={offline} glowColor={theme.severity.crit} tone="crit" />
    </div>
  )
}
