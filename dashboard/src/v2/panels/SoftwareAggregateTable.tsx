import { useMemo, useState, Fragment } from 'react'
import { ChevronDown, ChevronRight, Package, SearchX } from 'lucide-react'
import { useInstalledAppsAggregate, type AggregateRow } from '../hooks/useInstalledAppsAggregate'
import { useFleet } from '../providers/FleetProvider'
import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'

type Props = {
  q: string
  onlyOutdated: boolean
}

function outdatedCount(row: AggregateRow): number {
  return row.devices.filter(d => d.outdated).length
}

export function SoftwareAggregateTable({ q, onlyOutdated }: Props) {
  const { apps } = useInstalledAppsAggregate()
  const { state } = useFleet()
  const [expanded, setExpanded] = useState<string | null>(null)

  const deviceName = useMemo(() => {
    const out: Record<string, string> = {}
    for (const c of state.clients) out[c.id] = String(c.name ?? c.id)
    return out
  }, [state.clients])

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return apps.filter(a => {
      if (needle && !a.name.toLowerCase().includes(needle)) return false
      if (onlyOutdated && outdatedCount(a) === 0) return false
      return true
    })
  }, [apps, q, onlyOutdated])

  if (apps.length === 0) {
    return (
      <DataPanel title="Installed apps">
        <EmptyState
          icon={<Package size={28} strokeWidth={1.5} />}
          title="No inventory data yet."
          hint="Devices report on first connect — wait a few seconds, or click Refresh inventory."
        />
      </DataPanel>
    )
  }

  if (filtered.length === 0) {
    return (
      <DataPanel title={`Installed apps · ${apps.length}`}>
        <EmptyState icon={<SearchX size={28} strokeWidth={1.5} />} title={q ? `No apps match '${q}'.` : 'No apps match the current filter.'} />
      </DataPanel>
    )
  }

  return (
    <DataPanel title={`Installed apps · ${filtered.length}`}>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-[10px] uppercase tracking-wider text-slate-500">
            <th className="text-left px-4 py-2">App</th>
            <th className="text-left px-4 py-2">Versions</th>
            <th className="text-left px-4 py-2 w-32">Installed on</th>
            <th className="text-left px-4 py-2 w-24">Outdated</th>
          </tr>
        </thead>
        <tbody>
          {filtered.map(row => {
            const isOpen = expanded === row.name
            const outdated = outdatedCount(row)
            return (
              <Fragment key={row.name}>
                <tr className="border-t border-white/5 align-top hover:bg-white/[0.03] transition-colors">
                  <td className="px-4 py-2">
                    <button
                      type="button"
                      onClick={() => setExpanded(isOpen ? null : row.name)}
                      className="inline-flex items-center gap-1.5 text-left font-medium text-slate-200 hover:text-white"
                      aria-label={row.name}
                      aria-expanded={isOpen}
                    >
                      {isOpen
                        ? <ChevronDown size={14} className="text-slate-500 shrink-0" />
                        : <ChevronRight size={14} className="text-slate-500 shrink-0" />}
                      <span>{row.name}</span>
                    </button>
                  </td>
                  <td className="px-4 py-2 font-mono text-[10px] text-slate-400">
                    {row.versions.join(', ')}
                  </td>
                  <td className="px-4 py-2 text-slate-300">
                    {row.devices.length} {row.devices.length === 1 ? 'device' : 'devices'}
                  </td>
                  <td className={`px-4 py-2 ${outdated > 0 ? 'text-red-300 font-medium' : 'text-slate-600'}`}>
                    {outdated}
                  </td>
                </tr>
                {isOpen ? (
                  <tr className="border-t border-white/5 bg-black/20">
                    <td colSpan={4} className="px-4 py-2">
                      <ul className="text-[11px] text-slate-300 space-y-1">
                        {row.devices.map(d => (
                          <li key={d.clientId} className={d.outdated ? 'text-red-300' : ''}>
                            <span className="font-mono">{deviceName[d.clientId] ?? d.clientId}</span>
                            {' · '}
                            <span className="font-mono">{d.version}</span>
                            {d.outdated ? (
                              <>
                                {' · '}
                                outdated{d.latestVersion ? ` → ${d.latestVersion}` : ''}
                              </>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </DataPanel>
  )
}
