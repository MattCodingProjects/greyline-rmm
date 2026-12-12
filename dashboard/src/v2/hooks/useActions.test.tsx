import { renderHook, act, waitFor } from '@testing-library/react'
import { describe, it, expect, beforeEach, vi } from 'vitest'

// Mock the api module (path is relative to this test file)
vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))

// Mock the socket singleton
vi.mock('../../socket', () => ({
  default: { on: vi.fn(), off: vi.fn() },
}))

import { apiFetch } from '../../api'
import socket from '../../socket'
import { useActions } from './useActions'

function mockResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

describe('useActions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(apiFetch as any).mockResolvedValue(mockResponse([]))
  })

  it('fetches /api/actions/recent on mount with filter as query', async () => {
    renderHook(() => useActions({ status: 'failed', limit: 50 }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    const url = (apiFetch as any).mock.calls[0][0] as string
    expect(url).toContain('/api/actions/recent')
    expect(url).toContain('status=failed')
    expect(url).toContain('limit=50')
  })

  it('returns actions and toggles loading', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse([{ id: 'act-1', clientId: 'c', type: 'reboot', status: 'success', dispatchedAt: 0 }]))
    const { result } = renderHook(() => useActions({ limit: 50 }))
    expect(result.current.loading).toBe(true)
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.actions).toHaveLength(1)
    expect(result.current.actions[0].id).toBe('act-1')
  })

  it('re-fetches when filter changes', async () => {
    const { rerender } = renderHook(({ f }: { f: any }) => useActions(f), {
      initialProps: { f: { limit: 50 } as any },
    })
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    rerender({ f: { limit: 50, status: 'failed' } as any })
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2))
  })

  it('subscribes to action_result socket event and re-fetches on emit', async () => {
    renderHook(() => useActions({ limit: 50 }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    expect(socket.on).toHaveBeenCalledWith('action_result', expect.any(Function))
    const handler = (socket.on as any).mock.calls.find((c: any[]) => c[0] === 'action_result')[1]
    act(() => handler())
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2))
  })

  it('unsubscribes on unmount', () => {
    const { unmount } = renderHook(() => useActions({ limit: 50 }))
    unmount()
    expect(socket.off).toHaveBeenCalledWith('action_result', expect.any(Function))
  })

  it('exposes refetch', async () => {
    const { result } = renderHook(() => useActions({ limit: 50 }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    await act(async () => { await result.current.refetch() })
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('captures errors without crashing', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({ error: 'boom' }, 500))
    const { result } = renderHook(() => useActions({ limit: 50 }))
    await waitFor(() => expect(result.current.error).toBeTruthy())
    expect(result.current.actions).toEqual([])
  })
})
