import { Fragment } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useFleet } from '../providers/FleetProvider'
import type { FleetState } from '../providers/fleetReducer'

export type Crumb = { label: string; to?: string }

const TOP_LABELS: Record<string, string> = {
  alerts: 'Alerts',
  actions: 'Actions',
  customers: 'Customers',
  bot: 'Bot',
  security: 'Security',
  software: 'Software',
}

// Pure: derive the breadcrumb trail from a path + fleet state. The last crumb
// is the current page and has no `to` (not a link).
export function buildCrumbs(pathname: string, state: FleetState): Crumb[] {
  const seg = pathname.split('/').filter(Boolean)
  if (seg.length === 0) return [{ label: 'Home' }]

  const home: Crumb = { label: 'Home', to: '/' }
  const top = seg[0]

  if (top === 'devices' && seg[1]) {
    const id = seg[1]
    const client = state.clients.find((c) => c.id === id)
    const company = client ? state.companies.find((co) => co.id === client.companyId) : undefined
    const crumbs: Crumb[] = [home, { label: 'Customers', to: '/customers' }]
    if (company) crumbs.push({ label: String(company.name ?? company.id), to: `/customers/${company.id}` })
    crumbs.push({ label: client ? String(client.name ?? id) : id })
    return crumbs
  }

  if (top === 'customers') {
    if (seg[1]) {
      const co = state.companies.find((c) => c.id === seg[1])
      return [home, { label: 'Customers', to: '/customers' }, { label: co ? String(co.name ?? seg[1]) : seg[1] }]
    }
    return [home, { label: 'Customers' }]
  }

  if (top === 'alerts') {
    if (seg[1]) return [home, { label: 'Alerts', to: '/alerts' }, { label: `Alert ${seg[1]}` }]
    return [home, { label: 'Alerts' }]
  }

  return [home, { label: TOP_LABELS[top] ?? top }]
}

export function Breadcrumbs() {
  const { pathname } = useLocation()
  const { state } = useFleet()
  const crumbs = buildCrumbs(pathname, state)
  if (crumbs.length <= 1) return null // home — nothing to show

  return (
    <nav aria-label="Breadcrumb" className="mb-4 flex items-center gap-1.5 text-xs text-slate-500">
      {crumbs.map((c, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="text-slate-700">/</span>}
          {c.to
            ? <Link to={c.to} className="hover:text-slate-300 transition-colors">{c.label}</Link>
            : <span className="text-slate-300">{c.label}</span>}
        </Fragment>
      ))}
    </nav>
  )
}
