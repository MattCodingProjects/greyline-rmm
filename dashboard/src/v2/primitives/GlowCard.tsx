import type { ReactNode } from 'react'
import { cn } from './cn'

export const panelClass =
  'relative rounded-xl border border-white/[0.07] ' +
  'bg-gradient-to-b from-ink-raised to-[#131418] ' +
  'shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_8px_24px_rgba(0,0,0,0.35)]'

export function GlowCard({
  children,
  className,
  tone = 'neutral',
}: {
  children: ReactNode
  className?: string
  tone?: 'neutral' | 'ok' | 'warn' | 'crit'
}) {
  const toneRing = {
    neutral: 'border-white/[0.07]',
    ok: 'border-severity-ok/25',
    warn: 'border-severity-warn/25',
    crit: 'border-severity-crit/25',
  }[tone]

  return <div className={cn(panelClass, toneRing, className)}>{children}</div>
}
