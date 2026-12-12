import { Loader2 } from 'lucide-react'
import { cn } from './cn'

// Inline loading indicator. Used in place of a bare "Loading…" label so a fetch
// in flight reads as deliberate rather than as an empty panel.
export function Spinner({ label = 'Loading…', className }: { label?: string; className?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn('flex flex-col items-center justify-center py-12 text-slate-500', className)}
    >
      <Loader2 size={22} className="animate-spin text-slate-500" aria-hidden="true" />
      <span className="mt-2 text-xs text-slate-500">{label}</span>
    </div>
  )
}
