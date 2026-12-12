import { describe, it, expect } from 'vitest'
import { ACTION_CATALOG, CATEGORY_ORDER, type ActionDef } from './catalog'

const EXPECTED_TYPES = [
  'disk_usage', 'network_diagnostic', 'flush_dns', 'restart_wifi',
  'reboot', 'restart_service', 'kill_process',
  'restart_app', 'clear_app_cache', 'update_app', 'update_all',
  'empty_trash', 'clear_system_caches',
  'reset_printing_system', 'restart_audio',
]

describe('ACTION_CATALOG', () => {
  it('covers exactly the 15 dispatchable action types', () => {
    const keys = ACTION_CATALOG.map(a => a.key).sort()
    expect(keys).toEqual([...EXPECTED_TYPES].sort())
  })

  it('every action has a label, description and known category', () => {
    for (const a of ACTION_CATALOG) {
      expect(a.label.length).toBeGreaterThan(0)
      expect(a.description.length).toBeGreaterThan(0)
      expect(CATEGORY_ORDER).toContain(a.category)
    }
  })

  it('reboot and update_all are fire-and-forget; all others wait', () => {
    const FIRE = new Set(['reboot', 'update_all'])
    for (const a of ACTION_CATALOG) {
      expect(a.resultMode).toBe(FIRE.has(a.key) ? 'fire' : 'wait')
    }
  })

  it('input patterns mirror server validateActionPayload rules', () => {
    const byKey = (k: string) => ACTION_CATALOG.find(a => a.key === k) as ActionDef
    const SAFE_NAME = /^[A-Za-z0-9._-]{1,64}$/
    expect(byKey('restart_service').inputs.find(i => i.name === 'name')!.pattern!.source).toBe(SAFE_NAME.source)
    const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/
    expect(byKey('restart_app').inputs.find(i => i.name === 'app')!.pattern!.source).toBe(APP_NAME.source)
    const HOST = /^[A-Za-z0-9._-]{1,253}$/
    expect(byKey('network_diagnostic').inputs.find(i => i.name === 'host')!.pattern!.source).toBe(HOST.source)
  })

  it('marks destructive and privileged actions', () => {
    const byKey = (k: string) => ACTION_CATALOG.find(a => a.key === k) as ActionDef
    expect(byKey('reboot').destructive).toBe(true)
    expect(byKey('kill_process').destructive).toBe(true)
    expect(byKey('restart_service').destructive).toBe(true)
    expect(byKey('empty_trash').destructive).toBe(true)
    expect(byKey('reset_printing_system').privileged).toBe(true)
    expect(byKey('restart_audio').privileged).toBe(true)
  })
})
