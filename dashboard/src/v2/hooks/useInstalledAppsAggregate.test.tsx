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
import { useInstalledAppsAggregate } from './useInstalledAppsAggregate'

function mockResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

describe('useInstalledAppsAggregate', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.keys(handlers).forEach(k => delete handlers[k])
    ;(apiFetch as any).mockResolvedValue(mockResponse([]))
  })

  it('fetches /api/installed-apps/aggregate on mount', async () => {
    renderHook(() => useInstalledAppsAggregate())
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/installed-apps/aggregate'))
  })

  it('stores aggregated rows', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse([
      { name: 'Chrome', versions: ['124.0'], devices: [{ clientId: 'c-a', version: '124.0', outdated: false, latestVersion: null }] },
    ]))
    const { result } = renderHook(() => useInstalledAppsAggregate())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.apps).toHaveLength(1)
    expect(result.current.apps[0].name).toBe('Chrome')
  })

  it('refetches on action_result for list_installed_apps', async () => {
    renderHook(() => useInstalledAppsAggregate())
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    act(() => {
      handlers['action_result']?.({ actionId: 'a-1', type: 'list_installed_apps', status: 'success' })
    })
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2))
  })

  it('ignores action_result for OTHER action types', async () => {
    renderHook(() => useInstalledAppsAggregate())
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    act(() => {
      handlers['action_result']?.({ actionId: 'a-1', type: 'list_processes', status: 'success' })
    })
    await new Promise(r => setTimeout(r, 0))
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })

  it('captures errors', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({}, 502))
    const { result } = renderHook(() => useInstalledAppsAggregate())
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(result.current.apps).toEqual([])
  })

  it('refetch exposes manual reload', async () => {
    const { result } = renderHook(() => useInstalledAppsAggregate())
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    await act(async () => { await result.current.refetch() })
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })
})
