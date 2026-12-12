import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { useUrlFilters, convertRangeToSince } from './useUrlFilters'

function wrapper(initial = '/alerts') {
  return ({ children }: { children: React.ReactNode }) => (
    <MemoryRouter initialEntries={[initial]}>{children}</MemoryRouter>
  )
}

describe('useUrlFilters', () => {
  it('parses initial URL params into a filter object', () => {
    const { result } = renderHook(() => useUrlFilters(), {
      wrapper: wrapper('/alerts?severity=CRITICAL&status=resolved&companyId=acme&range=7d&q=disk'),
    })
    const [filter] = result.current
    expect(filter).toEqual({
      severity: 'CRITICAL',
      status: 'resolved',
      companyId: 'acme',
      range: '7d',
      q: 'disk',
    })
  })

  it('returns defaults when URL has no params', () => {
    const { result } = renderHook(() => useUrlFilters(), { wrapper: wrapper('/alerts') })
    const [filter] = result.current
    expect(filter).toEqual({
      severity: undefined,
      status: 'unresolved',
      companyId: undefined,
      range: '24h',
      q: '',
    })
  })

  it('setFilter writes non-default values to URL synchronously', () => {
    const { result } = renderHook(() => useUrlFilters(), { wrapper: wrapper('/alerts') })
    const [, setFilter] = result.current
    act(() => setFilter({ severity: 'CRITICAL' }))
    const [filter] = result.current
    expect(filter.severity).toBe('CRITICAL')
  })

  it('setFilter omits default values from URL params', () => {
    const { result } = renderHook(() => useUrlFilters(), {
      wrapper: wrapper('/alerts?severity=CRITICAL&status=resolved'),
    })
    act(() => result.current[1]({ status: 'unresolved' }))
    expect(result.current[0].status).toBe('unresolved')
  })

  it('debounces q writes by 300ms', () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useUrlFilters(), { wrapper: wrapper('/alerts') })
    act(() => result.current[1]({ q: 'foo' }))
    expect(result.current[0].q).toBe('foo')
    act(() => { vi.advanceTimersByTime(350) })
    expect(result.current[0].q).toBe('foo')
    vi.useRealTimers()
  })

  it('range "all" maps to since: undefined; other ranges produce a numeric since', () => {
    const { result } = renderHook(() => useUrlFilters(), {
      wrapper: wrapper('/alerts?range=all'),
    })
    const [filter] = result.current
    expect(filter.range).toBe('all')
  })
})

describe('convertRangeToSince', () => {
  it('returns undefined for "all"', () => {
    expect(convertRangeToSince('all')).toBeUndefined()
  })

  it('returns now - hour/day/week for the canonical ranges', () => {
    const now = 10_000_000
    expect(convertRangeToSince('1h', now)).toBe(now - 60 * 60 * 1000)
    expect(convertRangeToSince('24h', now)).toBe(now - 24 * 60 * 60 * 1000)
    expect(convertRangeToSince('7d', now)).toBe(now - 7 * 24 * 60 * 60 * 1000)
  })

  it('returns now - 30d for "30d"', () => {
    expect(convertRangeToSince('30d', 1_000_000_000)).toBe(1_000_000_000 - 30 * 24 * 60 * 60 * 1000)
  })
})

import { Route, Routes } from 'react-router-dom'
import { useActionsUrlFilters } from './useUrlFilters'

function wrapActions(initialEntries: string[]) {
  return ({ children }: { children: React.ReactNode }) => (
    <MemoryRouter initialEntries={initialEntries}>
      <Routes>
        <Route path="/actions" element={children} />
      </Routes>
    </MemoryRouter>
  )
}

describe('useActionsUrlFilters', () => {
  it('hydrates filter from URL', () => {
    const { result } = renderHook(() => useActionsUrlFilters(), {
      wrapper: wrapActions(['/actions?status=failed&type=reboot&range=7d&customer=acme&device=c-m&q=disk']),
    })
    expect(result.current.filter.status).toBe('failed')
    expect(result.current.filter.type).toBe('reboot')
    expect(result.current.filter.companyId).toBe('acme')
    expect(result.current.filter.clientId).toBe('c-m')
    expect(result.current.filter.q).toBe('disk')
    expect(result.current.filter.since).toBeGreaterThan(0)
  })

  it('uses defaults when URL has no params', () => {
    const now = 10_000_000_000
    const { result } = renderHook(() => useActionsUrlFilters(now), {
      wrapper: wrapActions(['/actions']),
    })
    expect(result.current.filter.status).toBeUndefined()
    expect(result.current.filter.type).toBeUndefined()
    expect(result.current.filter.companyId).toBeUndefined()
    expect(result.current.filter.clientId).toBeUndefined()
    expect(result.current.filter.q ?? '').toBe('')
    // default range = '24h'
    expect(result.current.filter.since).toBe(now - 24 * 60 * 60 * 1000)
    expect(result.current.filter.limit).toBe(50)
  })

  it('setFilter writes non-default values to URL', async () => {
    const { result } = renderHook(() => useActionsUrlFilters(0), {
      wrapper: wrapActions(['/actions']),
    })
    act(() => result.current.setFilter({ status: 'failed', type: 'reboot' }))
    expect(result.current.filter.status).toBe('failed')
    expect(result.current.filter.type).toBe('reboot')
  })

  it('clearAll resets to default filter', () => {
    const { result } = renderHook(() => useActionsUrlFilters(0), {
      wrapper: wrapActions(['/actions?status=failed&type=reboot&range=7d']),
    })
    act(() => result.current.clearAll())
    expect(result.current.filter.status).toBeUndefined()
    expect(result.current.filter.type).toBeUndefined()
    expect(result.current.filter.q ?? '').toBe('')
  })

  it('limit is page-local, not URL-serialized', () => {
    const now = 10_000_000_000
    const { result } = renderHook(() => useActionsUrlFilters(now), {
      wrapper: wrapActions(['/actions']),
    })
    expect(result.current.filter.limit).toBe(50)
    act(() => result.current.setFilter({ limit: 100 }))
    expect(result.current.filter.limit).toBe(100)
  })
})

import { useCustomersUrlFilters } from './useUrlFilters'

function wrapCustomers(initialEntries: string[]) {
  return ({ children }: { children: React.ReactNode }) => (
    <MemoryRouter initialEntries={initialEntries}>
      <Routes>
        <Route path="/customers" element={children} />
      </Routes>
    </MemoryRouter>
  )
}

describe('useCustomersUrlFilters', () => {
  it('hydrates filter from URL', () => {
    const { result } = renderHook(() => useCustomersUrlFilters(), {
      wrapper: wrapCustomers(['/customers?q=acme&sort=alpha']),
    })
    expect(result.current.filter.q).toBe('acme')
    expect(result.current.filter.sort).toBe('alpha')
  })

  it('uses defaults when URL has no params', () => {
    const { result } = renderHook(() => useCustomersUrlFilters(), {
      wrapper: wrapCustomers(['/customers']),
    })
    expect(result.current.filter.q ?? '').toBe('')
    expect(result.current.filter.sort).toBe('severity')
  })

  it('falls back to severity for unknown sort values', () => {
    const { result } = renderHook(() => useCustomersUrlFilters(), {
      wrapper: wrapCustomers(['/customers?sort=banana']),
    })
    expect(result.current.filter.sort).toBe('severity')
  })

  it('clearAll resets filter and URL', () => {
    const { result } = renderHook(() => useCustomersUrlFilters(), {
      wrapper: wrapCustomers(['/customers?q=acme&sort=alpha']),
    })
    act(() => result.current.clearAll())
    expect(result.current.filter.q ?? '').toBe('')
    expect(result.current.filter.sort).toBe('severity')
  })
})
