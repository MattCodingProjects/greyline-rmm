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
import { useDeviceInstalledApps } from './useDeviceInstalledApps'

function mockResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

describe('useDeviceInstalledApps', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Object.keys(handlers).forEach(k => delete handlers[k])
  })

  it('fetches /api/installed-apps/client/:id on mount and stores apps + collectedAt', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({
      apps: [
        { name: 'Chrome', version: '124.0', outdated: false, latestVersion: null },
        { name: 'Firefox', version: '127.0', outdated: true, latestVersion: '128.0' },
      ],
      collectedAt: 1717000000000,
    }))

    const { result } = renderHook(() => useDeviceInstalledApps('c-matt'))
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(apiFetch).toHaveBeenCalledWith('/api/installed-apps/client/c-matt')
    expect(result.current.apps).toHaveLength(2)
    expect(result.current.apps[0].name).toBe('Chrome')
    expect(result.current.collectedAt).toBe(1717000000000)
    expect(result.current.error).toBeNull()
  })

  it('treats HTTP 404 as "no scan yet" — empty apps, null collectedAt, no error', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({ error: 'no inventory' }, 404))

    const { result } = renderHook(() => useDeviceInstalledApps('c-empty'))
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.apps).toEqual([])
    expect(result.current.collectedAt).toBeNull()
    expect(result.current.error).toBeNull()
  })

  it('sets error on 500', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({ error: 'boom' }, 500))

    const { result } = renderHook(() => useDeviceInstalledApps('c-matt'))
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.error).toBeInstanceOf(Error)
    expect(result.current.error?.message).toContain('500')
    expect(result.current.apps).toEqual([])
    expect(result.current.collectedAt).toBeNull()
  })

  it('refetches when action_result matches clientId and type', async () => {
    ;(apiFetch as any)
      .mockResolvedValueOnce(mockResponse({ apps: [], collectedAt: 1 }))
      .mockResolvedValueOnce(mockResponse({
        apps: [{ name: 'NewApp', version: '1.0', outdated: false, latestVersion: null }],
        collectedAt: 2,
      }))

    const { result } = renderHook(() => useDeviceInstalledApps('c-matt'))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(apiFetch).toHaveBeenCalledTimes(1)

    act(() => {
      handlers['action_result']?.({
        actionId: 'a-1', type: 'list_installed_apps', status: 'success', clientId: 'c-matt',
      })
    })

    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2))
    expect(result.current.apps).toEqual([
      { name: 'NewApp', version: '1.0', outdated: false, latestVersion: null },
    ])
  })

  it('does NOT refetch when action_result is for a different client', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({ apps: [], collectedAt: 1 }))

    renderHook(() => useDeviceInstalledApps('c-matt'))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))

    act(() => {
      handlers['action_result']?.({
        actionId: 'a-2', type: 'list_installed_apps', status: 'success', clientId: 'c-other',
      })
    })

    // No second fetch
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })

  it('does NOT refetch when type is not list_installed_apps', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({ apps: [], collectedAt: 1 }))

    renderHook(() => useDeviceInstalledApps('c-matt'))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))

    act(() => {
      handlers['action_result']?.({
        actionId: 'a-3', type: 'list_processes', status: 'success', clientId: 'c-matt',
      })
    })

    expect(apiFetch).toHaveBeenCalledTimes(1)
  })
})
