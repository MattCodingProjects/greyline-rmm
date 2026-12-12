import { describe, it, expect } from 'vitest'
import { fleetReducer, initialFleetState, type FleetState } from './fleetReducer'

describe('fleetReducer', () => {
  it('returns initial state for unknown action', () => {
    // @ts-expect-error testing unknown action
    const s = fleetReducer(initialFleetState, { type: 'unknown' })
    expect(s).toBe(initialFleetState)
  })

  it('client_list replaces the clients array', () => {
    const s = fleetReducer(initialFleetState, {
      type: 'client_list',
      clients: [{ id: 'a', status: 'online' }, { id: 'b', status: 'offline' }],
    })
    expect(s.clients).toHaveLength(2)
    expect(s.clients[0].id).toBe('a')
  })

  it('health_update stores per-client metrics', () => {
    const s = fleetReducer(initialFleetState, {
      type: 'health_update',
      payload: { clientId: 'a', cpu: 42, ram: 60, disk: 75 },
    })
    expect(s.liveMetrics['a']).toEqual({ clientId: 'a', cpu: 42, ram: 60, disk: 75 })
  })

  it('new_alert prepends and respects the 200 cap', () => {
    const seed: FleetState = {
      ...initialFleetState,
      alerts: Array.from({ length: 200 }, (_, i) => ({ id: i, severity: 'INFO' })),
    }
    const s = fleetReducer(seed, {
      type: 'new_alert',
      alert: { id: 999, severity: 'CRITICAL' },
    })
    expect(s.alerts).toHaveLength(200)
    expect(s.alerts[0].id).toBe(999)
    expect(s.alerts[199].id).toBe(198) // last old alert dropped
  })

  it('alert_updated merges fields by id', () => {
    const seed: FleetState = {
      ...initialFleetState,
      alerts: [{ id: 1, severity: 'WARNING', resolved: false }],
    }
    const s = fleetReducer(seed, {
      type: 'alert_updated',
      alert: { id: 1, resolved: true },
    })
    expect(s.alerts[0]).toEqual({ id: 1, severity: 'WARNING', resolved: true })
  })

  it('alert_deleted removes by id', () => {
    const seed: FleetState = {
      ...initialFleetState,
      alerts: [{ id: 1, severity: 'INFO' }, { id: 2, severity: 'INFO' }],
    }
    const s = fleetReducer(seed, { type: 'alert_deleted', id: 1 })
    expect(s.alerts).toHaveLength(1)
    expect(s.alerts[0].id).toBe(2)
  })

  it('company_updated upserts companies by id', () => {
    const seed: FleetState = {
      ...initialFleetState,
      companies: [{ id: 'c1', name: 'Acme' }],
    }
    const s = fleetReducer(seed, {
      type: 'company_updated',
      company: { id: 'c1', name: 'Acme Bank' },
    })
    expect(s.companies[0].name).toBe('Acme Bank')
  })

  it('connection_changed flips connected boolean', () => {
    const s1 = fleetReducer(initialFleetState, { type: 'connection_changed', connected: true })
    expect(s1.connected).toBe(true)
    const s2 = fleetReducer(s1, { type: 'connection_changed', connected: false })
    expect(s2.connected).toBe(false)
  })
})
