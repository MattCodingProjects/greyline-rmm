import { describe, it, expect } from 'vitest'
import {
  selectFleetSummary,
  selectAlerts,
  selectCompaniesWithSeverity,
  selectCustomersHealth,
  selectSecurityPosture,
  SECURITY_ALERT_TYPES,
} from './selectors'
import type { FleetState } from '../providers/fleetReducer'

const base: FleetState = {
  clients: [],
  alerts: [],
  liveMetrics: {},
  companies: [],
  connected: true,
}

describe('selectFleetSummary', () => {
  it('counts by status', () => {
    const s: FleetState = {
      ...base,
      clients: [
        { id: 'a', status: 'online' },
        { id: 'b', status: 'online' },
        { id: 'c', status: 'offline' },
        { id: 'd', status: 'degraded' },
      ],
    }
    expect(selectFleetSummary(s)).toEqual({ online: 2, degraded: 1, offline: 1, total: 4 })
  })

  it('treats missing status as offline', () => {
    const s: FleetState = { ...base, clients: [{ id: 'a' }] }
    expect(selectFleetSummary(s)).toEqual({ online: 0, degraded: 0, offline: 1, total: 1 })
  })
})

describe('selectAlerts', () => {
  const seed: FleetState = {
    ...base,
    clients: [{ id: 'c1', companyId: 'co1' }],
    alerts: [
      { id: 1, severity: 'CRITICAL', clientId: 'c1', resolved: false },
      { id: 2, severity: 'WARNING', client_id: 'c1', resolved: false },
      { id: 3, severity: 'INFO', clientId: 'c1', resolved: true },
    ],
  }

  it('returns all by default', () => {
    expect(selectAlerts(seed, {})).toHaveLength(3)
  })

  it('limit slices', () => {
    expect(selectAlerts(seed, { limit: 2 })).toHaveLength(2)
  })

  it('severity filters', () => {
    expect(selectAlerts(seed, { severity: 'CRITICAL' })).toHaveLength(1)
  })

  it('companyId filters via client lookup', () => {
    expect(selectAlerts(seed, { companyId: 'co1' })).toHaveLength(3)
    expect(selectAlerts(seed, { companyId: 'other' })).toHaveLength(0)
  })

  it('unresolvedOnly drops resolved', () => {
    expect(selectAlerts(seed, { unresolvedOnly: true })).toHaveLength(2)
  })
})

describe('selectCompaniesWithSeverity', () => {
  it('annotates with worst unresolved severity', () => {
    const s: FleetState = {
      ...base,
      companies: [{ id: 'c1', name: 'Acme' }, { id: 'c2', name: 'Beta' }],
      clients: [
        { id: 'd1', companyId: 'c1' },
        { id: 'd2', companyId: 'c2' },
      ],
      alerts: [
        { id: 1, severity: 'CRITICAL', clientId: 'd1', resolved: false },
        { id: 2, severity: 'WARNING', clientId: 'd2', resolved: false },
        { id: 3, severity: 'CRITICAL', clientId: 'd2', resolved: true },
      ],
    }
    const out = selectCompaniesWithSeverity(s)
    expect(out.find(c => c.id === 'c1')?._worstSeverity).toBe('CRITICAL')
    expect(out.find(c => c.id === 'c2')?._worstSeverity).toBe('WARNING')
  })

  it('OK when no alerts', () => {
    const s: FleetState = { ...base, companies: [{ id: 'c1' }] }
    expect(selectCompaniesWithSeverity(s)[0]._worstSeverity).toBe('OK')
  })
})

describe('selectAlerts — new dimensions', () => {
  const seed: FleetState = {
    ...base,
    clients: [{ id: 'c1', companyId: 'co1' }],
    alerts: [
      { id: 1, severity: 'CRITICAL', clientId: 'c1', resolved: false, timestamp: 5000, type: 'disk_full',     detail: 'Disk at 96%' },
      { id: 2, severity: 'WARNING',  clientId: 'c1', resolved: false, timestamp: 4000, type: 'mac_updates',   detail: 'updates pending' },
      { id: 3, severity: 'INFO',     clientId: 'c1', resolved: true,  timestamp: 3000, type: 'agent_reconnect', detail: 'reconnected' },
    ],
  }

  it('since drops alerts older than the threshold', () => {
    expect(selectAlerts(seed, { since: 4000 })).toHaveLength(2) // ids 1, 2
    expect(selectAlerts(seed, { since: 5000 })).toHaveLength(1) // id 1 only
    expect(selectAlerts(seed, { since: 10000 })).toHaveLength(0)
  })

  it('q matches case-insensitively against type and detail', () => {
    expect(selectAlerts(seed, { q: 'DISK' }).map(a => a.id)).toEqual([1])
    expect(selectAlerts(seed, { q: 'pending' }).map(a => a.id)).toEqual([2])
    expect(selectAlerts(seed, { q: 'no-match' })).toHaveLength(0)
    expect(selectAlerts(seed, { q: '' })).toHaveLength(3) // empty string → no filter
  })

  it('status: unresolved drops resolved', () => {
    expect(selectAlerts(seed, { status: 'unresolved' }).map(a => a.id)).toEqual([1, 2])
  })

  it('status: resolved keeps only resolved', () => {
    expect(selectAlerts(seed, { status: 'resolved' }).map(a => a.id)).toEqual([3])
  })

  it('status: all returns everything', () => {
    expect(selectAlerts(seed, { status: 'all' })).toHaveLength(3)
  })

  it('unresolvedOnly: true still works (backcompat alias for status: unresolved)', () => {
    expect(selectAlerts(seed, { unresolvedOnly: true }).map(a => a.id)).toEqual([1, 2])
  })

  it('combined filters compose (since + q + status)', () => {
    expect(
      selectAlerts(seed, { since: 4000, q: 'updates', status: 'unresolved' }).map(a => a.id),
    ).toEqual([2])
  })
})

describe('selectCustomersHealth', () => {
  function build() {
    return {
      companies: [
        { id: 'acme',  name: 'Acme Bank' },
        { id: 'grey',  name: 'Greyline Group' },
        { id: 'reef',  name: 'North Reef Co.' },
      ],
      clients: [
        { id: 'c-a1', companyId: 'acme', name: 'Acme-1', status: 'online' },
        { id: 'c-a2', companyId: 'acme', name: 'Acme-2', status: 'online' },
        { id: 'c-a3', companyId: 'acme', name: 'Acme-3', status: 'online' },
        { id: 'c-g1', companyId: 'grey', name: 'Grey-1', status: 'online' },
        { id: 'c-g2', companyId: 'grey', name: 'Grey-2', status: 'offline' },
        { id: 'c-g3', companyId: 'grey', name: 'Grey-3', status: 'online' },
        { id: 'c-r1', companyId: 'reef', name: 'Reef-1', status: 'online' },
        { id: 'c-r2', companyId: 'reef', name: 'Reef-2', status: 'offline' },
      ],
      alerts: [
        // grey: 2 unresolved WARN + 1 resolved CRIT
        { id: 'al-1', clientId: 'c-g1', severity: 'WARNING', resolved: false },
        { id: 'al-2', clientId: 'c-g3', severity: 'WARNING', resolved: false },
        { id: 'al-3', clientId: 'c-g2', severity: 'CRITICAL', resolved: true },
        // reef: 1 unresolved CRIT + 3 unresolved WARN
        { id: 'al-4', clientId: 'c-r1', severity: 'CRITICAL', resolved: false },
        { id: 'al-5', clientId: 'c-r2', severity: 'WARNING',  resolved: false },
        { id: 'al-6', clientId: 'c-r2', severity: 'WARNING',  resolved: false },
        { id: 'al-7', clientId: 'c-r1', severity: 'WARNING',  resolved: false },
      ],
    } as any
  }

  it('counts devices total + online per company', () => {
    const rows = selectCustomersHealth(build())
    const acme = rows.find(r => r.id === 'acme')!
    const grey = rows.find(r => r.id === 'grey')!
    expect(acme.totalDevices).toBe(3)
    expect(acme.onlineDevices).toBe(3)
    expect(grey.totalDevices).toBe(3)
    expect(grey.onlineDevices).toBe(2)
  })

  it('buckets unresolved alerts by severity per company', () => {
    const rows = selectCustomersHealth(build())
    const reef = rows.find(r => r.id === 'reef')!
    expect(reef.alertCounts).toEqual({ CRITICAL: 1, WARNING: 3, INFO: 0 })
  })

  it('ignores resolved alerts', () => {
    const rows = selectCustomersHealth(build())
    const grey = rows.find(r => r.id === 'grey')!
    expect(grey.alertCounts.CRITICAL).toBe(0)
    expect(grey.alertCounts.WARNING).toBe(2)
  })

  it('worstSeverity uses CRITICAL > WARNING > INFO > null precedence', () => {
    const rows = selectCustomersHealth(build())
    expect(rows.find(r => r.id === 'acme')!.worstSeverity).toBeNull()
    expect(rows.find(r => r.id === 'grey')!.worstSeverity).toBe('WARNING')
    expect(rows.find(r => r.id === 'reef')!.worstSeverity).toBe('CRITICAL')
  })

  it('q filter — case-insensitive name substring', () => {
    const rows = selectCustomersHealth(build(), { q: 'REEF' })
    expect(rows.map(r => r.id)).toEqual(['reef'])
  })

  it('sort=severity puts CRITICAL first, then WARNING, then null, ties by name asc', () => {
    const rows = selectCustomersHealth(build(), { sort: 'severity' })
    expect(rows.map(r => r.id)).toEqual(['reef', 'grey', 'acme'])
  })

  it('sort=alpha sorts by name ascending', () => {
    const rows = selectCustomersHealth(build(), { sort: 'alpha' })
    expect(rows.map(r => r.name)).toEqual(['Acme Bank', 'Greyline Group', 'North Reef Co.'])
  })

  it('sort=devices sorts by totalDevices desc, ties by name asc', () => {
    const rows = selectCustomersHealth(build(), { sort: 'devices' })
    expect(rows.map(r => r.id)).toEqual(['acme', 'grey', 'reef'])
  })
})

describe('SECURITY_ALERT_TYPES', () => {
  it('includes all agent-emitted security categories', () => {
    expect(SECURITY_ALERT_TYPES).toContain('Firewall Disabled')
    expect(SECURITY_ALERT_TYPES).toContain('Antivirus Not Active')
    expect(SECURITY_ALERT_TYPES).toContain('Gatekeeper Disabled')
    expect(SECURITY_ALERT_TYPES).toContain('XProtect Not Found')
    expect(SECURITY_ALERT_TYPES).toContain('Malware Process Detected')
    expect(SECURITY_ALERT_TYPES).toContain('macOS Updates Available')
    expect(SECURITY_ALERT_TYPES).toContain('Windows Updates Overdue')
    expect(SECURITY_ALERT_TYPES).toContain('Unexpected Shutdown')
  })
})

describe('selectSecurityPosture', () => {
  function build() {
    return {
      companies: [{ id: 'co-1', name: 'Acme' }],
      clients: [
        { id: 'c-a', companyId: 'co-1', name: 'A' },
        { id: 'c-b', companyId: 'co-1', name: 'B' },
        { id: 'c-c', companyId: 'co-1', name: 'C' },
      ],
      alerts: [
        { id: 'al-1', clientId: 'c-a', type: 'Firewall Disabled',         severity: 'CRITICAL', resolved: false, timestamp: 1 },
        { id: 'al-2', clientId: 'c-a', type: 'Antivirus Not Active',      severity: 'CRITICAL', resolved: false, timestamp: 2 },
        { id: 'al-3', clientId: 'c-b', type: 'Gatekeeper Disabled',       severity: 'CRITICAL', resolved: false, timestamp: 3 },
        { id: 'al-4', clientId: 'c-b', type: 'Malware Process Detected',  severity: 'CRITICAL', resolved: false, timestamp: 4 },
        { id: 'al-5', clientId: 'c-c', type: 'macOS Updates Available',   severity: 'WARNING',  resolved: false, timestamp: 5 },
        { id: 'al-6', clientId: 'c-c', type: 'Windows Updates Overdue',   severity: 'WARNING',  resolved: false, timestamp: 6 },
        { id: 'al-7', clientId: 'c-c', type: 'Firewall Disabled',         severity: 'CRITICAL', resolved: true,  timestamp: 7 },
        { id: 'al-8', clientId: 'c-a', type: 'Critical Memory Usage',     severity: 'WARNING',  resolved: false, timestamp: 8 },
      ],
    } as any
  }

  it('returns 0 counts on empty state', () => {
    const empty = { companies: [], clients: [], alerts: [] } as any
    const r = selectSecurityPosture(empty)
    expect(r.firewallOff.deviceCount).toBe(0)
    expect(r.avMissing.deviceCount).toBe(0)
    expect(r.malware.deviceCount).toBe(0)
    expect(r.updatesOverdue.deviceCount).toBe(0)
  })

  it('buckets Firewall Disabled into firewallOff', () => {
    const r = selectSecurityPosture(build())
    expect(r.firewallOff.deviceCount).toBe(1)
    expect(r.firewallOff.devices).toEqual(['c-a'])
  })

  it('buckets all three AV sub-types into avMissing', () => {
    const r = selectSecurityPosture(build())
    expect(r.avMissing.deviceCount).toBe(2)
    expect(r.avMissing.devices.sort()).toEqual(['c-a', 'c-b'])
  })

  it('buckets Malware Process Detected into malware', () => {
    const r = selectSecurityPosture(build())
    expect(r.malware.deviceCount).toBe(1)
    expect(r.malware.devices).toEqual(['c-b'])
  })

  it('buckets both update types into updatesOverdue and dedupes per device', () => {
    const r = selectSecurityPosture(build())
    expect(r.updatesOverdue.deviceCount).toBe(1)
    expect(r.updatesOverdue.devices).toEqual(['c-c'])
  })

  it('ignores resolved alerts', () => {
    const r = selectSecurityPosture(build())
    expect(r.firewallOff.devices).not.toContain('c-c')
  })
})

describe('selectAlerts with types filter', () => {
  it('filters to only matching alert types', () => {
    const state = {
      companies: [], clients: [],
      alerts: [
        { id: 1, type: 'Firewall Disabled',  resolved: false },
        { id: 2, type: 'Critical Memory Usage', resolved: false },
        { id: 3, type: 'Malware Process Detected', resolved: false },
      ],
    } as any
    const r = selectAlerts(state, { types: ['Firewall Disabled', 'Malware Process Detected'] } as any)
    expect(r.map(a => a.id).sort()).toEqual([1, 3])
  })

  it('skips types filter when undefined or empty (backcompat)', () => {
    const state = {
      companies: [], clients: [],
      alerts: [{ id: 1, type: 'anything', resolved: false }],
    } as any
    expect(selectAlerts(state, {} as any).length).toBe(1)
    expect(selectAlerts(state, { types: [] } as any).length).toBe(1)
  })
})
