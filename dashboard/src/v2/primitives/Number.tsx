import { cn } from './cn'

export function Num({
  value,
  glow,
  glowColor = '#5b7fff',
  className,
}: {
  value: number | string
  glow?: boolean
  glowColor?: string
  className?: string
}) {
  return (
    <span
      className={cn('tabular-nums tracking-tight', className)}
      style={glow ? { textShadow: `0 0 12px ${glowColor}80` } : undefined}
    >
      {value}
    </span>
  )
}
