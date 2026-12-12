import type { ReactNode } from 'react'
import { cn } from './cn'
import { panelClass } from './GlowCard'

export function DataPanel({
  children,
  className,
  title,
}: {
  children: ReactNode
  className?: string
  title?: string
}) {
  return (
    <div className={cn(panelClass, className)}>
      {title && (
        <div className="px-4 py-2 border-b border-brand-border text-[10px] uppercase tracking-[1.5px] text-slate-500">
          {title}
        </div>
      )}
      <div>{children}</div>
    </div>
  )
}
