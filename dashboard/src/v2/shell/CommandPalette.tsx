import { useState, useMemo, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Laptop, Building2 } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog'
import { useFleet } from '../providers/FleetProvider'

type Props = { open: boolean; onOpenChange: (o: boolean) => void }

type Item = { kind: 'device' | 'customer'; id: string; label: string; sublabel?: string; to: string }

const MAX_RESULTS = 20

export function CommandPalette({ open, onOpenChange }: Props) {
  const navigate = useNavigate()
  const { state } = useFleet()
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)

  const items = useMemo<Item[]>(() => {
    const devices: Item[] = state.clients.map((c) => ({
      kind: 'device',
      id: c.id,
      label: String(c.name ?? c.id),
      sublabel: c.status === 'online' ? 'online' : 'offline',
      to: `/devices/${c.id}`,
    }))
    const customers: Item[] = state.companies.map((co) => ({
      kind: 'customer',
      id: co.id,
      label: String(co.name ?? co.id),
      to: `/customers/${co.id}`,
    }))
    const all = [...devices, ...customers]
    const term = q.trim().toLowerCase()
    const matched = term
      ? all.filter((i) => i.label.toLowerCase().includes(term) || i.id.toLowerCase().includes(term))
      : all
    return matched.slice(0, MAX_RESULTS)
  }, [state, q])

  // Reset query + selection each time the palette opens.
  useEffect(() => {
    if (open) { setQ(''); setActive(0) }
  }, [open])
  // Keep the highlight in range as the result set changes.
  useEffect(() => { setActive(0) }, [q])

  function choose(item: Item) {
    onOpenChange(false)
    navigate(item.to)
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(a + 1, items.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (items[active]) choose(items[active])
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="p-0 overflow-hidden bg-slate-950 border-slate-800 sm:max-w-lg">
        <DialogTitle className="sr-only">Search devices and customers</DialogTitle>
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search devices and customers…"
          aria-label="Search devices and customers"
          className="w-full bg-transparent px-4 py-3 text-sm text-slate-100 outline-none border-b border-slate-800 placeholder:text-slate-600"
        />
        <ul className="max-h-80 overflow-y-auto py-1">
          {items.length === 0 && (
            <li className="px-4 py-3 text-xs text-slate-500">No matches.</li>
          )}
          {items.map((item, i) => (
            <li key={`${item.kind}:${item.id}`}>
              <button
                type="button"
                onClick={() => choose(item)}
                onMouseEnter={() => setActive(i)}
                className={`w-full text-left flex items-center gap-2 px-4 py-2 text-sm transition-colors ${
                  i === active ? 'bg-slate-800/70 text-white' : 'text-slate-200'
                }`}
              >
                {item.kind === 'device'
                  ? <Laptop className="size-4 text-slate-400 shrink-0" />
                  : <Building2 className="size-4 text-slate-400 shrink-0" />}
                <span className="flex-1 truncate">{item.label}</span>
                <span className="text-[10px] uppercase tracking-wider text-slate-600">
                  {item.kind}
                </span>
                {item.sublabel && <span className="text-[10px] text-slate-500">{item.sublabel}</span>}
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  )
}
