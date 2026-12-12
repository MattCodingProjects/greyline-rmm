import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { screen } from '@testing-library/dom'

vi.mock('../hooks/useBotHealth', () => ({
  useBotHealth: () => ({ health: null, loading: true, error: null, refetch: vi.fn() }),
}))
vi.mock('../hooks/useBotVolume', () => ({
  useBotVolume: () => ({ volume: null, loading: true, error: null, refetch: vi.fn() }),
}))
vi.mock('../hooks/useBotConversations', () => ({
  useBotConversations: () => ({ conversations: [], loading: false, error: null, refetch: vi.fn(), fetchHistory: vi.fn() }),
}))

import { BotView } from './BotView'

describe('BotView', () => {
  it('renders header + four panels', () => {
    render(<BotView />)
    expect(screen.getByText(/^Bot$/)).toBeInTheDocument()
    expect(screen.getByText(/service health/i)).toBeInTheDocument()
    expect(screen.getByText(/inbound/i)).toBeInTheDocument()
    expect(screen.getAllByText(/active conversations/i).length).toBeGreaterThan(0)
    expect(screen.getByText(/send test message/i)).toBeInTheDocument()
  })
})
