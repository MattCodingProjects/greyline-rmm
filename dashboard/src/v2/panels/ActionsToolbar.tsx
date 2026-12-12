import { Search } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { useCompanies } from '../hooks/useCompanies'
import { useFleet } from '../providers/FleetProvider'
import type { ActionsFilter, AlertsListRange } from '../hooks/useUrlFilters'

type Props = {
  filter: ActionsFilter
  onChange: (patch: Partial<Omit<ActionsFilter, 'since' | 'limit'>> & { range?: AlertsListRange; limit?: number }) => void
  onClearAll: () => void
  totalMatched: number
  totalSelected: number
  onToggleSelectAll: () => void
  hasNonDefaultFilters: boolean
}

const STATUSES: Array<{ label: string; value: ActionsFilter['status'] }> = [
  { label: 'All statuses', value: undefined },
  { label: 'Pending',      value: 'pending' },
  { label: 'Success',      value: 'success' },
  { label: 'Failed',       value: 'failed' },
  { label: 'Timeout',      value: 'timeout' },
]

const ACTION_TYPES = [
  'kill_process', 'restart_service', 'reboot', 'list_processes',
  'disk_usage', 'network_diagnostic', 'flush_dns', 'restart_wifi',
  'restart_app', 'clear_app_cache', 'update_app', 'empty_trash',
  'clear_system_caches', 'reset_printing_system', 'restart_audio',
] as const

const RANGES: Array<{ label: string; value: AlertsListRange }> = [
  { label: 'Last 1 hour',   value: '1h' },
  { label: 'Last 24 hours', value: '24h' },
  { label: 'Last 7 days',   value: '7d' },
  { label: 'Last 30 days',  value: '30d' },
  { label: 'All time',      value: 'all' },
]

function statusLabel(v: ActionsFilter['status']): string {
  return STATUSES.find(s => s.value === v)?.label ?? 'All statuses'
}

function typeLabel(v: string | undefined): string {
  return v ?? 'All types'
}

export function ActionsToolbar({
  filter,
  onChange,
  onClearAll,
  totalMatched,
  totalSelected,
  onToggleSelectAll,
  hasNonDefaultFilters,
}: Props) {
  const companies = useCompanies()
  const { state } = useFleet()
  const clients = state.clients

  const [params] = useSearchParams()
  const rangeValue = (params.get('range') ?? '24h') as AlertsListRange
  const rangeLbl = RANGES.find(r => r.value === rangeValue)?.label ?? 'Last 24 hours'

  const selectedCompany = filter.companyId ? companies.find(c => c.id === filter.companyId) : null
  const selectedClient  = filter.clientId  ? clients.find(c => c.id === filter.clientId)   : null

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[260px]">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={filter.q ?? ''}
            onChange={e => onChange({ q: e.target.value })}
            placeholder="Search actions..."
            className="w-full bg-white/5 border border-white/10 rounded-md pl-9 pr-3 py-2 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-accent/50"
          />
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">{statusLabel(filter.status)}</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {STATUSES.map(s => (
              <DropdownMenuItem key={String(s.value)} onClick={() => onChange({ status: s.value })}>
                {s.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">{typeLabel(filter.type)}</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-72 overflow-y-auto">
            <DropdownMenuItem onClick={() => onChange({ type: undefined })}>All types</DropdownMenuItem>
            {ACTION_TYPES.map(t => (
              <DropdownMenuItem key={t} onClick={() => onChange({ type: t })}>
                {t}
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
            <DropdownMenuItem onClick={() => onChange({ companyId: undefined })}>All customers</DropdownMenuItem>
            {companies.map(c => (
              <DropdownMenuItem key={c.id} onClick={() => onChange({ companyId: c.id })}>
                {String(c.name ?? c.id)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">
              {selectedClient ? String(selectedClient.name ?? selectedClient.id) : 'All devices'}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-72 overflow-y-auto">
            <DropdownMenuItem onClick={() => onChange({ clientId: undefined })}>All devices</DropdownMenuItem>
            {clients.map(c => (
              <DropdownMenuItem key={c.id} onClick={() => onChange({ clientId: c.id })}>
                {String(c.name ?? c.id)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm">{rangeLbl}</Button>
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
            aria-label="Select all visible actions"
          />
          <span>
            {totalMatched} {totalMatched === 1 ? 'action' : 'actions'}
            {totalSelected > 0 ? ` · ${totalSelected} selected` : ''}
          </span>
        </label>
        {hasNonDefaultFilters ? (
          <button onClick={onClearAll} className="ml-auto underline text-accent-light">
            Clear all filters
          </button>
        ) : null}
      </div>
    </div>
  )
}
