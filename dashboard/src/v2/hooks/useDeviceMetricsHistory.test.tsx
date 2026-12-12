import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))

const handlers: Record<string, ((payload: unknown) => void) | undefined> = {}
vi.mock('../../socket', () => ({
  default: {
    on: vi.fn((evt: string, fn: (p: unknown) => void) => { handlers[evt] = fn }),
    off: vi.fn((evt: string) => { delete handlers[evt] }),
  },
}))

import { apiFetch } from '../../api'
import { useDeviceMetricsHistory } from './useDeviceMetricsHistory'

function mockResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

describe('useDeviceMetricsHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.keys(handlers).forEach(k => delete handlers[k])
    ;(apiFetch as any).mockResolvedValue(mockResponse([]))
  })

  it('fetches /api/metrics/:id/history on mount', async () => {
    renderHook(() => useDeviceMetricsHistory('c-matt'))
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    const url = (apiFetch as any).mock.calls[0][0] as string
    expect(url).toBe('/api/metrics/c-matt/history')
  })

  it('coerces string numeric fields and normalizes timestamp', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse([
      { cpu: '23.4', ram: '64', disk: '87.0', timestamp: '1000000' },
    ]))
    const { result } = renderHook(() => useDeviceMetricsHistory('c-matt'))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.points).toEqual([
      { cpu: 23.4, ram: 64, disk: 87, timestamp: 1000000 },
    ])
  })

  it('appends a new point on matching health_update socket event', async () => {
    const { result } = renderHook(() => useDeviceMetricsHistory('c-matt'))
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => {
      handlers['health_update']?.({ clientId: 'c-matt', cpu: 10, ram: 20, disk: 30 })
    })
    expect(result.current.points).toHaveLength(1)
    expect(result.current.points[0].cpu).toBe(10)
    expect(typeof result.current.points[0].timestamp).toBe('number')
  })

  it('ignores health_update for OTHER clientIds', async () => {
    const { result } = renderHook(() => useDeviceMetricsHistory('c-matt'))
    await waitFor(() => expect(result.current.loading).toBe(false))
    act(() => {
      handlers['health_update']?.({ clientId: 'c-other', cpu: 99, ram: 99, disk: 99 })
    })
    expect(result.current.points).toEqual([])
  })

  it('caps points.length at 100 (drops oldest)', async () => {
    const seed = Array.from({ length: 100 }, (_, i) => ({ cpu: i, ram: i, disk: i, timestamp: i }))
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse(seed))
    const { result } = renderHook(() => useDeviceMetricsHistory('c-matt'))
    await waitFor(() => expect(result.current.points).toHaveLength(100))
    act(() => {
      handlers['health_update']?.({ clientId: 'c-matt', cpu: 999, ram: 999, disk: 999 })
    })
    expect(result.current.points).toHaveLength(100)
    expect(result.current.points[0].cpu).toBe(1)
    expect(result.current.points[99].cpu).toBe(999)
  })

  it('unsubscribes on unmount', async () => {
    const { unmount } = renderHook(() => useDeviceMetricsHistory('c-matt'))
    await waitFor(() => expect(handlers['health_update']).toBeDefined())
    unmount()
    expect(handlers['health_update']).toBeUndefined()
  })

  it('captures fetch errors without crashing', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({ error: 'boom' }, 500))
    const { result } = renderHook(() => useDeviceMetricsHistory('c-matt'))
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(result.current.points).toEqual([])
  })

  it('refetch re-issues the fetch', async () => {
    const { result } = renderHook(() => useDeviceMetricsHistory('c-matt'))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    await act(async () => { await result.current.refetch() })
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })
})
