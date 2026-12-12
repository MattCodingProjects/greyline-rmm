import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({
    state: {
      clients: [
        { id: 'c-a1', companyId: 'acme' },
        { id: 'c-a2', companyId: 'acme' },
        { id: 'c-g1', companyId: 'grey' },
      ],
      companies: [],
      alerts: [],
    },
  }),
}))

import { apiFetch } from '../../api'
import { useCustomerLastActions } from './useCustomerLastActions'

function mockResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

describe('useCustomerLastActions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(apiFetch as any).mockResolvedValue(mockResponse([]))
  })

  it('fetches /api/actions/recent?limit=200 on mount', async () => {
    renderHook(() => useCustomerLastActions())
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    const url = (apiFetch as any).mock.calls[0][0] as string
    expect(url).toContain('/api/actions/recent')
    expect(url).toContain('limit=200')
  })

  it('groups by company and returns max dispatchedAt per company', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse([
      { id: 'act-1', clientId: 'c-a1', dispatchedAt: 1000 },
      { id: 'act-2', clientId: 'c-a2', dispatchedAt: 5000 },
      { id: 'act-3', clientId: 'c-g1', dispatchedAt: 3000 },
    ]))
    const { result } = renderHook(() => useCustomerLastActions())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.lastActionByCompanyId).toEqual({
      acme: 5000,
      grey: 3000,
    })
  })

  it('skips actions whose clientId is not in fleet state', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse([
      { id: 'act-orphan', clientId: 'c-unknown', dispatchedAt: 9000 },
      { id: 'act-known',  clientId: 'c-a1',      dispatchedAt: 4000 },
    ]))
    const { result } = renderHook(() => useCustomerLastActions())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.lastActionByCompanyId).toEqual({ acme: 4000 })
  })

  it('loading toggles correctly', async () => {
    const { result } = renderHook(() => useCustomerLastActions())
    expect(result.current.loading).toBe(true)
    await waitFor(() => expect(result.current.loading).toBe(false))
  })

  it('refetch re-issues the fetch', async () => {
    const { result } = renderHook(() => useCustomerLastActions())
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    await act(async () => { await result.current.refetch() })
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('captures errors without crashing', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({ error: 'boom' }, 500))
    const { result } = renderHook(() => useCustomerLastActions())
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(result.current.lastActionByCompanyId).toEqual({})
  })
})
