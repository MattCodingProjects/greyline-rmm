import type { ReactNode } from 'react'
import { Inbox } from 'lucide-react'

// Centered empty state with a contextual icon. Pass `icon` for a screen-specific
// glyph (a Lucide element, e.g. <Bell size={28} strokeWidth={1.5} />); omit it
// for the neutral default. `icon={null}` suppresses the icon entirely.
export function EmptyState({
  title,
  hint,
  icon,
}: {
  title: string
  hint?: ReactNode
  icon?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center justify-center py-12 px-4 text-center text-slate-500">
      {icon !== null && (
        <div className="mb-3 text-slate-600">
          {icon ?? <Inbox size={28} strokeWidth={1.5} />}
        </div>
      )}
      <p className="text-sm text-slate-400">{title}</p>
      {hint && <p className="text-xs mt-1.5 text-slate-600 max-w-xs">{hint}</p>}
    </div>
  )
}
