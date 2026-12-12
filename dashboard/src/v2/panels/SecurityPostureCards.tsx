import { useFleet } from '../providers/FleetProvider'
import { selectSecurityPosture, type SecurityPostureBucket } from '../hooks/selectors'

type CardDef = {
  key: keyof ReturnType<typeof selectSecurityPosture>
  label: string
  nonZeroTone: 'crit' | 'warn'
}

const CARDS: CardDef[] = [
  { key: 'firewallOff',    label: 'Firewall off',         nonZeroTone: 'crit' },
  { key: 'avMissing',      label: 'Antivirus missing',    nonZeroTone: 'crit' },
  { key: 'malware',        label: 'Malware detected',     nonZeroTone: 'crit' },
  { key: 'updatesOverdue', label: 'OS updates overdue',   nonZeroTone: 'warn' },
]

const TONE_CLASSES = {
  ok:   { border: 'border-l-severity-ok',   text: 'text-severity-ok'   },
  crit: { border: 'border-l-severity-crit', text: 'text-severity-crit' },
  warn: { border: 'border-l-severity-warn', text: 'text-severity-warn' },
}

export function SecurityPostureCards() {
  const { state } = useFleet()
  const posture = selectSecurityPosture(state)

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
      {CARDS.map(c => {
        const bucket: SecurityPostureBucket = posture[c.key]
        const tone: 'ok' | 'crit' | 'warn' = bucket.deviceCount === 0 ? 'ok' : c.nonZeroTone
        const toneCls = TONE_CLASSES[tone]
        return (
          <div
            key={c.key}
            data-test="posture-card"
            data-tone={tone}
            className={`rounded-lg border border-white/10 bg-black/30 px-5 py-4 border-l-[3px] ${toneCls.border}`}
          >
            <div className="text-[10px] uppercase tracking-wider text-slate-500">{c.label}</div>
            <div data-test="posture-count" className={`text-2xl font-semibold mt-1 ${toneCls.text}`}>
              {bucket.deviceCount}
            </div>
            <div className="text-[10px] text-slate-600 mt-1">
              {bucket.deviceCount === 1 ? '1 device affected' : `${bucket.deviceCount} devices affected`}
            </div>
          </div>
        )
      })}
    </div>
  )
}
