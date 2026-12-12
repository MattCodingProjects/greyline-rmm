import { Search } from 'lucide-react'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import type { CustomersFilter } from '../hooks/useUrlFilters'
import type { CustomersSort } from '../hooks/selectors'

const SORT_OPTIONS: Array<{ label: string; value: CustomersSort }> = [
  { label: 'Severity',     value: 'severity' },
  { label: 'Alphabetical', value: 'alpha' },
  { label: 'Device count', value: 'devices' },
]

function sortLabel(v: CustomersSort): string {
  return SORT_OPTIONS.find(o => o.value === v)?.label ?? 'Severity'
}

type Props = {
  filter: CustomersFilter
  onChange: (patch: Partial<CustomersFilter>) => void
  hasNonDefaultFilters: boolean
  onClearAll: () => void
}

export function CustomersToolbar({ filter, onChange, hasNonDefaultFilters, onClearAll }: Props) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <div className="relative flex-1 min-w-[260px]">
        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
        <input
          type="text"
          value={filter.q}
          onChange={e => onChange({ q: e.target.value })}
          placeholder="Search customers..."
          className="w-full bg-white/5 border border-white/10 rounded-md pl-9 pr-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-accent/50"
        />
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm">{sortLabel(filter.sort)}</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {SORT_OPTIONS.map(o => (
            <DropdownMenuItem key={o.value} onClick={() => onChange({ sort: o.value })}>
              {o.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      {hasNonDefaultFilters ? (
        <button onClick={onClearAll} className="ml-auto text-xs underline text-accent-light">
          Clear all
        </button>
      ) : null}
    </div>
  )
}
