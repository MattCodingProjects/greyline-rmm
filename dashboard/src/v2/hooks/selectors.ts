import type { FleetState, Alert, Company, Client } from '../providers/fleetReducer'

export type FleetSummary = {
  online: number
  degraded: number
  offline: number
  total: number
}

export function selectFleetSummary(state: FleetState): FleetSummary {
  let online = 0, degraded = 0, offline = 0
  for (const c of state.clients) {
    if (c.status === 'online') online++
    else if (c.status === 'degraded') degraded++
    else offline++
  }
  return { online, degraded, offline, total: state.clients.length }
}

export type AlertStatus = 'resolved' | 'unresolved' | 'all'

export type AlertFilter = {
  companyId?: string | null
  clientId?: string
  severity?: Alert['severity']
  status?: AlertStatus
  /** @deprecated use `status: 'unresolved'`. Kept for one release for backcompat. */
  unresolvedOnly?: boolean
  since?: number    // epoch ms; drops alerts with timestamp strictly less than this
  q?: string         // case-insensitive substring match against type + detail
  limit?: number
  types?: string[]   // whitelist of alert type strings; undefined or [] = no filter
}

function alertClientId(a: Alert): string | undefined {
  return (a.clientId as string | undefined) ?? (a.client_id as string | undefined)
}

function effectiveStatus(filter: AlertFilter): AlertStatus | undefined {
  if (filter.status) return filter.status
  if (filter.unresolvedOnly) return 'unresolved'
  return undefined
}

export function selectAlerts(state: FleetState, filter: AlertFilter): Alert[] {
  const { companyId, clientId, severity, since, q, limit } = filter
  const status = effectiveStatus(filter)
  let out = state.alerts

  if (clientId) {
    out = out.filter(a => alertClientId(a) === clientId)
  } else if (companyId) {
    const clientIds = new Set(
      state.clients.filter(c => c.companyId === companyId).map(c => c.id),
    )
    out = out.filter(a => {
      const id = alertClientId(a)
      return id !== undefined && clientIds.has(id)
    })
  }

  if (severity) out = out.filter(a => a.severity === severity)

  if (status === 'unresolved') out = out.filter(a => !a.resolved)
  else if (status === 'resolved') out = out.filter(a => !!a.resolved)
  // 'all' or undefined → no status filter

  if (typeof since === 'number') {
    out = out.filter(a => {
      const ts = typeof a.timestamp === 'number' ? a.timestamp : Number(a.timestamp)
      return Number.isFinite(ts) && ts >= since
    })
  }

  if (q && q.length > 0) {
    const needle = q.toLowerCase()
    out = out.filter(a => {
      const type = String(a.type ?? '').toLowerCase()
      const detail = String(a.detail ?? '').toLowerCase()
      return type.includes(needle) || detail.includes(needle)
    })
  }

  if (filter.types && filter.types.length > 0) {
    const allow = new Set(filter.types)
    out = out.filter(a => typeof a.type === 'string' && allow.has(a.type))
  }

  if (typeof limit === 'number') out = out.slice(0, limit)
  return out
}

export type CompanyWithSeverity = Company & {
  _worstSeverity: 'CRITICAL' | 'WARNING' | 'OK'
}

export function selectCompaniesWithSeverity(state: FleetState): CompanyWithSeverity[] {
  return state.companies.map(c => {
    const clientIds = new Set(
      state.clients.filter(cl => cl.companyId === c.id).map(cl => cl.id),
    )
    const open = state.alerts.filter(a => {
      const id = alertClientId(a)
      return id !== undefined && clientIds.has(id) && !a.resolved
    })
    const hasCrit = open.some(a => a.severity === 'CRITICAL')
    const hasWarn = open.some(a => a.severity === 'WARNING')
    const worst: CompanyWithSeverity['_worstSeverity'] = hasCrit
      ? 'CRITICAL'
      : hasWarn
        ? 'WARNING'
        : 'OK'
    return { ...c, _worstSeverity: worst }
  })
}

// ── selectCustomersHealth ────────────────────────────────────────────────────

export type CustomerHealthSeverity = 'CRITICAL' | 'WARNING' | 'INFO' | null

export type CustomerHealth = {
  id: string
  name: string
  worstSeverity: CustomerHealthSeverity
  alertCounts: { CRITICAL: number; WARNING: number; INFO: number }
  totalDevices: number
  onlineDevices: number
}

export type CustomersSort = 'severity' | 'alpha' | 'devices'

const SEVERITY_RANK: Record<NonNullable<CustomerHealthSeverity>, number> = {
  CRITICAL: 0,
  WARNING:  1,
  INFO:     2,
}

function compareNameAsc(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name)
}

export function selectCustomersHealth(
  state: FleetState,
  opts: { q?: string; sort?: CustomersSort } = {},
): CustomerHealth[] {
  const rows: CustomerHealth[] = state.companies.map(co => {
    const clientIds = new Set(
      state.clients.filter(c => c.companyId === co.id).map(c => c.id),
    )
    const totalDevices = clientIds.size
    let onlineDevices = 0
    for (const c of state.clients) {
      if (c.companyId === co.id && c.status === 'online') onlineDevices++
    }

    const counts = { CRITICAL: 0, WARNING: 0, INFO: 0 }
    for (const a of state.alerts) {
      if (a.resolved) continue
      const cid = alertClientId(a)
      if (cid === undefined || !clientIds.has(cid)) continue
      const sev = a.severity
      if (sev === 'CRITICAL' || sev === 'WARNING' || sev === 'INFO') counts[sev]++
    }

    const worstSeverity: CustomerHealthSeverity =
      counts.CRITICAL > 0 ? 'CRITICAL'
      : counts.WARNING > 0 ? 'WARNING'
      : counts.INFO > 0 ? 'INFO'
      : null

    return {
      id: co.id,
      name: String(co.name ?? co.id),
      worstSeverity,
      alertCounts: counts,
      totalDevices,
      onlineDevices,
    }
  })

  const q = opts.q?.trim().toLowerCase()
  let out = q
    ? rows.filter(r => r.name.toLowerCase().includes(q))
    : rows

  const sort: CustomersSort = opts.sort ?? 'severity'
  if (sort === 'alpha') {
    out = [...out].sort(compareNameAsc)
  } else if (sort === 'devices') {
    out = [...out].sort((a, b) => {
      if (b.totalDevices !== a.totalDevices) return b.totalDevices - a.totalDevices
      return compareNameAsc(a, b)
    })
  } else {
    out = [...out].sort((a, b) => {
      const ra = a.worstSeverity === null ? 99 : SEVERITY_RANK[a.worstSeverity]
      const rb = b.worstSeverity === null ? 99 : SEVERITY_RANK[b.worstSeverity]
      if (ra !== rb) return ra - rb
      return compareNameAsc(a, b)
    })
  }

  return out
}

export const SECURITY_ALERT_TYPES = [
  'Firewall Disabled',
  'Antivirus Not Active',
  'Gatekeeper Disabled',
  'XProtect Not Found',
  'Malware Process Detected',
  'macOS Updates Available',
  'Windows Updates Overdue',
  'Unexpected Shutdown',
] as const

export type SecurityPostureBucket = {
  deviceCount: number
  devices: string[]
}

export type SecurityPosture = {
  firewallOff:    SecurityPostureBucket
  avMissing:      SecurityPostureBucket
  malware:        SecurityPostureBucket
  updatesOverdue: SecurityPostureBucket
}

const FIREWALL_TYPES = ['Firewall Disabled']
const AV_TYPES = ['Antivirus Not Active', 'Gatekeeper Disabled', 'XProtect Not Found']
const MALWARE_TYPES = ['Malware Process Detected']
const UPDATES_TYPES = ['macOS Updates Available', 'Windows Updates Overdue']

function bucketByCategory(state: FleetState, allowedTypes: string[]): SecurityPostureBucket {
  const allow = new Set(allowedTypes)
  const devices = new Set<string>()
  for (const a of state.alerts) {
    if (a.resolved) continue
    if (typeof a.type !== 'string' || !allow.has(a.type)) continue
    const cid = alertClientId(a)
    if (cid) devices.add(cid)
  }
  return { deviceCount: devices.size, devices: [...devices] }
}

export function selectSecurityPosture(state: FleetState): SecurityPosture {
  return {
    firewallOff:    bucketByCategory(state, FIREWALL_TYPES),
    avMissing:      bucketByCategory(state, AV_TYPES),
    malware:        bucketByCategory(state, MALWARE_TYPES),
    updatesOverdue: bucketByCategory(state, UPDATES_TYPES),
  }
}

export function selectUnassignedDevices(state: FleetState): Client[] {
  return state.clients.filter(c => !c.companyId)
}
