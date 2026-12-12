import { cn } from './cn'

type Sev = 'CRITICAL' | 'WARNING' | 'INFO'

export function SeverityBadge({ severity, className }: { severity: Sev; className?: string }) {
  const styles = {
    CRITICAL: 'bg-severity-crit/10 text-severity-crit',
    WARNING:  'bg-severity-warn/10 text-severity-warn',
    INFO:     'bg-severity-idle/10 text-severity-idle',
  }[severity]
  const dot = {
    CRITICAL: 'bg-severity-crit',
    WARNING:  'bg-severity-warn',
    INFO:     'bg-severity-idle',
  }[severity]
  const label = { CRITICAL: 'CRIT', WARNING: 'WARN', INFO: 'INFO' }[severity]
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-semibold',
        styles,
        className,
      )}
    >
      <span className={cn('w-1.5 h-1.5 rounded-full', dot)} aria-hidden />
      {label}
    </span>
  )
}
