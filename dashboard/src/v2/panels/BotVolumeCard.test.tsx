import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { screen } from '@testing-library/dom'

vi.mock('../hooks/useBotVolume', () => ({
  useBotVolume: vi.fn(),
}))

import { useBotVolume } from '../hooks/useBotVolume'
import { BotVolumeCard } from './BotVolumeCard'

describe('BotVolumeCard', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders three counters with today values', () => {
    ;(useBotVolume as any).mockReturnValue({
      volume: {
        today:   { inbound: 47, outbound: 52, escalated: 3 },
        last24h: { inbound: 99, outbound: 104, escalated: 5 },
      },
      loading: false, error: null, refetch: vi.fn(),
    })
    render(<BotVolumeCard />)
    expect(screen.getByText('47')).toBeInTheDocument()
    expect(screen.getByText('52')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByText(/inbound/i)).toBeInTheDocument()
    expect(screen.getByText(/outbound/i)).toBeInTheDocument()
    expect(screen.getByText(/escalated/i)).toBeInTheDocument()
  })

  it('shows last24h sub-line', () => {
    ;(useBotVolume as any).mockReturnValue({
      volume: {
        today:   { inbound: 47, outbound: 52, escalated: 3 },
        last24h: { inbound: 99, outbound: 104, escalated: 5 },
      },
      loading: false, error: null, refetch: vi.fn(),
    })
    render(<BotVolumeCard />)
    expect(screen.getByText(/99 in 24h/i)).toBeInTheDocument()
    expect(screen.getByText(/104 in 24h/i)).toBeInTheDocument()
    expect(screen.getByText(/5 in 24h/i)).toBeInTheDocument()
  })

  it('shows "—" when volume is null (loading)', () => {
    ;(useBotVolume as any).mockReturnValue({
      volume: null, loading: true, error: null, refetch: vi.fn(),
    })
    const { container } = render(<BotVolumeCard />)
    expect(container.textContent).toMatch(/—/)
  })
})
