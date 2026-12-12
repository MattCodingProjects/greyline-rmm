import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'

vi.mock('../hooks/useBotHealth', () => ({
  useBotHealth: vi.fn(),
}))

import { useBotHealth } from '../hooks/useBotHealth'
import { BotHealthCard } from './BotHealthCard'

describe('BotHealthCard', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders uptime, last inbound, webhook, redis status', () => {
    ;(useBotHealth as any).mockReturnValue({
      health: {
        uptime: 12_345,
        lastInboundAt: Date.now() - 120_000,
        webhookUrl: 'https://bot.example.com/webhook',
        redisHealthy: true,
      },
      loading: false, error: null, refetch: vi.fn(),
    })
    render(<BotHealthCard />)
    expect(screen.getByText(/uptime/i)).toBeInTheDocument()
    expect(screen.getByText(/last inbound/i)).toBeInTheDocument()
    expect(screen.getByText(/bot\.example\.com/)).toBeInTheDocument()
    expect(screen.getByText(/redis/i)).toBeInTheDocument()
  })

  it('shows "—" for null lastInboundAt', () => {
    ;(useBotHealth as any).mockReturnValue({
      health: { uptime: 100, lastInboundAt: null, webhookUrl: 'http://x', redisHealthy: true },
      loading: false, error: null, refetch: vi.fn(),
    })
    const { container } = render(<BotHealthCard />)
    expect(container.textContent).toMatch(/last inbound[^\n]*—/i)
  })

  it('shows error state with Refresh button when fetch fails', () => {
    const refetch = vi.fn()
    ;(useBotHealth as any).mockReturnValue({
      health: null, loading: false, error: new Error('boom'), refetch,
    })
    render(<BotHealthCard />)
    expect(screen.getByText(/unreachable/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }))
    expect(refetch).toHaveBeenCalled()
  })

  it('shows loading state', () => {
    ;(useBotHealth as any).mockReturnValue({
      health: null, loading: true, error: null, refetch: vi.fn(),
    })
    render(<BotHealthCard />)
    expect(screen.getByText(/loading/i)).toBeInTheDocument()
  })
})
