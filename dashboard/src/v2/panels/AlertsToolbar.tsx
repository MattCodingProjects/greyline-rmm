import { Search } from 'lucide-react'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { useCompanies } from '../hooks/useCompanies'
import type { AlertsListFilter, AlertsListRange } from '../hooks/useUrlFilters'

type Props = {
  filter: AlertsListFilter
  onChange: (patch: Partial<AlertsListFilter>) => void
  totalMatched: number
  totalSelected: number
  onToggleSelectAll: () => void
  hasNonDefaultFilters: boolean
  onClearAll: () => void
}

const SEVERITIES: Array<{ label: string; value: AlertsListFilter['severity'] }> = [
  { label: 'All severities', value: undefined },
  { label: 'CRITICAL',       value: 'CRITICAL' },
  { label: 'WARNING',        value: 'WARNING' },
  { label: 'INFO',           value: 'INFO' },
]

const STATUSES: Array<{ label: string; value: AlertsListFilter['status'] }> = [
  { label: 'Unresolved', value: 'unresolved' },
  { label: 'Resolved',   value: 'resolved' },
  { label: 'All',        value: 'all' },
]

const RANGES: Array<{ label: string; value: AlertsListRange }> = [
  { label: 'Last 1 hour',   value: '1h' },
  { label: 'Last 24 hours', value: '24h' },
  { label: 'Last 7 days',   value: '7d' },
  { label: 'All time',      value: 'all' },
]

function severityLabel(v: AlertsListFilter['severity']): string {
  return SEVERITIES.find(s => s.value === v)?.label ?? 'All severities'
}

function statusLabel(v: AlertsListFilter['status']): string {
  return STATUSES.find(s => s.value === v)?.label ?? 'Unresolved'
}

function rangeLabel(v: AlertsListRange): string {
  return RANGES.find(r => r.value === v)?.label ?? 'Last 24 hours'
}

export function AlertsToolbar({
  filter,
  onChange,
  totalMatched,
  totalSelected,
  onToggleSelectAll,
  hasNonDefaultFilters,
  onClearAll,
}: Props) {
  const companies = useCompanies()
  const selectedCompany = filter.companyId
    ? companies.find(c => c.id === filter.companyId)
    : null

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[260px]">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={filter.q}
            onChange={e => onChange({ q: e.target.value })}
            placeholder="Search alerts..."
            className="w-full bg-white/5 border border-white/10 rounded-md pl-9 pr-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-accent/50"
          />
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">{severityLabel(filter.severity)}</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {SEVERITIES.map(s => (
              <DropdownMenuItem key={String(s.value)} onClick={() => onChange({ severity: s.value })}>
                {s.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">{statusLabel(filter.status)}</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {STATUSES.map(s => (
              <DropdownMenuItem key={s.value} onClick={() => onChange({ status: s.value })}>
                {s.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">
              {selectedCompany ? String(selectedCompany.name ?? selectedCompany.id) : 'All customers'}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-72 overflow-y-auto">
            <DropdownMenuItem onClick={() => onChange({ companyId: undefined })}>
              All customers
            </DropdownMenuItem>
            {companies.map(c => (
              <DropdownMenuItem key={c.id} onClick={() => onChange({ companyId: c.id })}>
                {String(c.name ?? c.id)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">{rangeLabel(filter.range)}</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {RANGES.map(r => (
              <DropdownMenuItem key={r.value} onClick={() => onChange({ range: r.value })}>
                {r.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex items-center gap-3 text-[11px] text-slate-500">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={totalSelected > 0 && totalSelected === totalMatched}
            onChange={onToggleSelectAll}
            className="w-3.5 h-3.5 rounded border-white/20 bg-white/5 accent-accent"
            aria-label="Select all visible alerts"
          />
          <span>
            {totalMatched} {totalMatched === 1 ? 'alert' : 'alerts'}
            {totalSelected > 0 ? ` · ${totalSelected} selected` : ''}
          </span>
        </label>
        {hasNonDefaultFilters && (
          <button onClick={onClearAll} className="ml-auto underline text-accent-light">
            Clear all filters
          </button>
        )}
      </div>
    </div>
  )
}
