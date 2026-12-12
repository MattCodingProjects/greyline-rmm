import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { useRegisteredApps, _resetRegisteredAppsCache } from './useRegisteredApps'

vi.mock('../../api', () => ({ apiFetch: vi.fn() }))
import { apiFetch } from '../../api'
const mockFetch = apiFetch as unknown as ReturnType<typeof vi.fn>

beforeEach(() => { mockFetch.mockReset(); _resetRegisteredAppsCache() })

describe('useRegisteredApps', () => {
  it('fetches and returns the registered app list', async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ([{ key: 'chrome', name: 'Google Chrome' }]) })
    const { result } = renderHook(() => useRegisteredApps())
    await waitFor(() => expect(result.current.apps.length).toBe(1))
    expect(result.current.apps[0]).toEqual({ key: 'chrome', name: 'Google Chrome' })
    expect(mockFetch).toHaveBeenCalledWith('/api/actions/registered-apps', expect.anything())
  })

  it('exposes an empty list on fetch failure (non-fatal)', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    const { result } = renderHook(() => useRegisteredApps())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.apps).toEqual([])
  })
})
