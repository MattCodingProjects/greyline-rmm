import { cn } from './cn'
import type { Severity } from '../theme'

export function StatusDot({
  severity = 'idle',
  className,
  pulse,
  label,
}: {
  severity?: Severity
  className?: string
  pulse?: boolean
  /** Accessible label when the dot conveys status on its own (no adjacent text). Omit for decorative dots. */
  label?: string
}) {
  const color = {
    crit: 'bg-severity-crit',
    warn: 'bg-severity-warn',
    ok:   'bg-severity-ok',
    idle: 'bg-severity-idle',
  }[severity]
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      title={label}
      className={cn(
        'inline-block w-2 h-2 rounded-full',
        color,
        pulse && 'animate-pulse',
        className,
      )}
    />
  )
}
