import { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { ChevronRight } from 'lucide-react'
import type { ActionRecord } from '../hooks/useActions'
import { timeAgo } from '../utils/timeAgo'

const BORDER_BY_STATUS: Record<ActionRecord['status'], string> = {
  success: 'border-severity-ok',
  failed:  'border-severity-crit',
  timeout: 'border-severity-crit',
  pending: 'border-severity-idle',
}

const DOT_BY_STATUS: Record<ActionRecord['status'], string> = {
  success: 'bg-severity-ok',
  failed:  'bg-severity-crit',
  timeout: 'bg-severity-crit',
  pending: 'bg-severity-idle animate-pulse',
}

function paramsDisplay(action: ActionRecord): string {
  const p = action.payload ?? {}
  if (action.type === 'kill_process' && typeof p.name === 'string') return p.name
  if (action.type === 'restart_service' && typeof p.service === 'string') return p.service
  if (action.type === 'restart_app' && typeof p.bundleId === 'string') return p.bundleId
  if (Object.keys(p).length === 0) return '—'
  return JSON.stringify(p)
}

export function ActionRow({
  action,
  deviceName,
  customerName,
  selected,
  onToggle,
}: {
  action: ActionRecord
  deviceName: string
  customerName: string
  selected: boolean
  onToggle: (id: string) => void
}) {
  const [expanded, setExpanded] = useState(false)

  const border = BORDER_BY_STATUS[action.status] ?? 'border-severity-warn'
  const dot = DOT_BY_STATUS[action.status] ?? 'bg-severity-warn'

  return (
    <li className={`pl-3 border-l-2 ${border}`}>
      <div className="flex items-center gap-3 px-3 py-2 hover:bg-white/5 transition-colors">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggle(action.id)}
          onClick={e => e.stopPropagation()}
          className="w-3.5 h-3.5 rounded border-white/20 bg-white/5 accent-accent cursor-pointer"
          aria-label={`Select action ${action.id}`}
        />
        <span className={`inline-block h-2 w-2 rounded-full ${dot}`} aria-hidden />
        <span className="font-mono text-xs text-slate-300 truncate">{action.type}</span>
        <span className="font-mono text-xs text-slate-200 truncate">{paramsDisplay(action)}</span>
        <span className="font-mono text-[10px] text-slate-500 truncate">{deviceName}</span>
        <span className="font-mono text-[10px] text-slate-600 truncate">{customerName}</span>
        <span className="font-mono text-[10px] text-slate-600 truncate">by {action.dispatchedBy ?? 'unknown'}</span>
        <span className="font-mono text-[10px] text-slate-600 ml-auto flex-shrink-0">{timeAgo(action.dispatchedAt)}</span>
        <button
          type="button"
          aria-label={expanded ? 'collapse details' : 'expand details'}
          onClick={() => setExpanded(e => !e)}
          className="text-slate-500 hover:text-slate-200 flex-shrink-0"
        >
          <ChevronRight className={`h-4 w-4 transition-transform ${expanded ? 'rotate-90' : ''}`} />
        </button>
      </div>

      <AnimatePresence initial={false}>
        {expanded ? (
          <motion.pre
            key="exp"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="overflow-hidden mx-3 mb-2 rounded bg-black/40 px-3 py-2 text-[11px] text-slate-400 font-mono whitespace-pre-wrap"
          >
{`exit:   ${action.exitCode ?? '—'}
stderr: ${action.stderr || '(empty)'}
stdout: ${action.stdout || '(empty)'}`}
          </motion.pre>
        ) : null}
      </AnimatePresence>
    </li>
  )
}
