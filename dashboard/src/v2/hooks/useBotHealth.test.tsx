import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))

import { apiFetch } from '../../api'
import { useBotHealth } from './useBotHealth'

function mockResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

describe('useBotHealth', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(apiFetch as any).mockResolvedValue(mockResponse({
      uptime: 100, lastInboundAt: 1700000000000, webhookUrl: 'http://x', redisHealthy: true,
    }))
  })

  it('fetches /api/bot/health on mount', async () => {
    renderHook(() => useBotHealth())
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/bot/health'))
  })

  it('returns health and toggles loading', async () => {
    const { result } = renderHook(() => useBotHealth())
    expect(result.current.loading).toBe(true)
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.health).toMatchObject({ uptime: 100, redisHealthy: true })
  })

  it('captures errors', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({}, 502))
    const { result } = renderHook(() => useBotHealth())
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(result.current.health).toBeNull()
  })

  it('refetch re-issues the fetch', async () => {
    const { result } = renderHook(() => useBotHealth())
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    await act(async () => { await result.current.refetch() })
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })
})
