import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'

vi.mock('../../api', () => ({ apiFetch: vi.fn() }))

import { apiFetch } from '../../api'
import { useBotConversations } from './useBotConversations'

function mockResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

describe('useBotConversations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(apiFetch as any).mockResolvedValue(mockResponse([]))
  })

  it('fetches /api/bot/conversations on mount', async () => {
    renderHook(() => useBotConversations())
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/bot/conversations'))
  })

  it('stores summaries returned by the API', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse([
      { phoneNumber: '+27821234567', messageCount: 14, lastActivityAt: 100, identity: { fullName: 'Matt', tenantName: 'Acme' } },
    ]))
    const { result } = renderHook(() => useBotConversations())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.conversations).toHaveLength(1)
    expect(result.current.conversations[0].phoneNumber).toBe('+27821234567')
  })

  it('fetchHistory calls /api/bot/conversations/:phone', async () => {
    const { result } = renderHook(() => useBotConversations())
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1))
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({
      phoneNumber: '+27821234567',
      messages: [{ role: 'user', content: 'hi' }],
    }))
    await act(async () => {
      const detail = await result.current.fetchHistory('+27821234567')
      expect(detail.messages).toHaveLength(1)
    })
    const callUrls = (apiFetch as any).mock.calls.map((c: any[]) => c[0])
    expect(callUrls).toContain('/api/bot/conversations/' + encodeURIComponent('+27821234567'))
  })
})
