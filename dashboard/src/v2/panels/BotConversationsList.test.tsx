import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'

vi.mock('../hooks/useBotConversations', () => ({
  useBotConversations: vi.fn(),
}))

import { useBotConversations } from '../hooks/useBotConversations'
import { BotConversationsList } from './BotConversationsList'

function setupHook(overrides: any = {}) {
  ;(useBotConversations as any).mockReturnValue({
    conversations: [],
    loading: false,
    error: null,
    refetch: vi.fn(),
    fetchHistory: vi.fn(async () => ({ phoneNumber: '+27821234567', messages: [] })),
    ...overrides,
  })
}

describe('BotConversationsList', () => {
  beforeEach(() => vi.clearAllMocks())

  it('shows empty state when no conversations', () => {
    setupHook()
    render(<BotConversationsList />)
    expect(screen.getByText(/no active conversations/i)).toBeInTheDocument()
  })

  it('renders rows with anonymized phone and identity', () => {
    setupHook({ conversations: [
      { phoneNumber: '+27821234567', messageCount: 14, lastActivityAt: Date.now() - 120_000,
        identity: { fullName: 'Matt Jacobson', tenantName: 'Acme Bank' } },
    ] })
    render(<BotConversationsList />)
    expect(screen.getByText(/\+27.*4710/)).toBeInTheDocument()
    expect(screen.getByText(/Matt Jacobson/)).toBeInTheDocument()
    expect(screen.getByText(/Acme Bank/)).toBeInTheDocument()
  })

  it('shows "Unknown" when identity is null', () => {
    setupHook({ conversations: [
      { phoneNumber: '+27000000000', messageCount: 3, lastActivityAt: 0, identity: null },
    ] })
    render(<BotConversationsList />)
    expect(screen.getByText(/unknown/i)).toBeInTheDocument()
  })

  it('clicking View expands row and calls fetchHistory', async () => {
    const fetchHistory = vi.fn(async () => ({
      phoneNumber: '+27821234567',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
    }))
    setupHook({
      conversations: [
        { phoneNumber: '+27821234567', messageCount: 2, lastActivityAt: 0, identity: null },
      ],
      fetchHistory,
    })
    render(<BotConversationsList />)
    fireEvent.click(screen.getByRole('button', { name: /view/i }))
    await waitFor(() => expect(fetchHistory).toHaveBeenCalledWith('+27821234567'))
    expect(screen.getByText(/hello/)).toBeInTheDocument()
  })

  it('only one row is expanded at a time', async () => {
    const fetchHistory = vi.fn(async (phone: string) => ({
      phoneNumber: phone,
      messages: [{ role: 'user', content: 'msg-for-' + phone }],
    }))
    setupHook({
      conversations: [
        { phoneNumber: '+27821234567', messageCount: 1, lastActivityAt: 0, identity: null },
        { phoneNumber: '+27821111111', messageCount: 1, lastActivityAt: 0, identity: null },
      ],
      fetchHistory,
    })
    render(<BotConversationsList />)
    const viewButtons = screen.getAllByRole('button', { name: /view/i })
    fireEvent.click(viewButtons[0])
    await waitFor(() => expect(fetchHistory).toHaveBeenCalledTimes(1))
    fireEvent.click(viewButtons[1])
    await waitFor(() => expect(fetchHistory).toHaveBeenCalledTimes(2))
    expect(screen.queryByText(/msg-for-\+27821234567/)).not.toBeInTheDocument()
  })
})
