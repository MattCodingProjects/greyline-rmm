import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('../../api', () => ({ apiFetch: vi.fn() }))

import { apiFetch } from '../../api'
import { useBotVolume } from './useBotVolume'

const sampleBody = {
  today:   { inbound: 1, outbound: 2, escalated: 0 },
  last24h: { inbound: 3, outbound: 5, escalated: 1 },
}
function mockResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

describe('useBotVolume', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(apiFetch as any).mockResolvedValue(mockResponse(sampleBody))
    vi.useFakeTimers()
  })
  afterEach(() => { vi.useRealTimers() })

  it('fetches on mount', async () => {
    renderHook(() => useBotVolume(Infinity))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(apiFetch).toHaveBeenCalledWith('/api/bot/volume')
  })

  it('re-fetches at interval', async () => {
    renderHook(() => useBotVolume(5000))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(apiFetch).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(apiFetch).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(apiFetch).toHaveBeenCalledTimes(3)
  })

  it('cleans up interval on unmount', async () => {
    const { unmount } = renderHook(() => useBotVolume(5000))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(apiFetch).toHaveBeenCalledTimes(1)
    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(20000) })
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })

  it('Infinity disables polling', async () => {
    renderHook(() => useBotVolume(Infinity))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(apiFetch).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000_000) })
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })
})
