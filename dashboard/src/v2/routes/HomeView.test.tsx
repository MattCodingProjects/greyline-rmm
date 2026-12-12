import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../panels/FleetStatusPanel', () => ({ FleetStatusPanel: () => null }))
vi.mock('../panels/LiveAlertFeed', () => ({ LiveAlertFeed: () => null }))
vi.mock('../panels/CustomerRoster', () => ({ CustomerRoster: () => null }))

const clientsRef = { current: [] as any[] }
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({ state: { clients: clientsRef.current, companies: [], liveMetrics: {}, alerts: [], connected: true }, dispatch: vi.fn() }),
}))

import { HomeView } from './HomeView'

describe('HomeView unassigned callout', () => {
  it('shows the callout when there are unassigned devices', () => {
    clientsRef.current = [{ id: 'a' }, { id: 'b', companyId: 'co-1' }]
    render(<MemoryRouter><HomeView /></MemoryRouter>)
    expect(screen.getByText(/need(s)? assigning/i)).toBeInTheDocument()
  })
  it('hides the callout when all assigned', () => {
    clientsRef.current = [{ id: 'b', companyId: 'co-1' }]
    render(<MemoryRouter><HomeView /></MemoryRouter>)
    expect(screen.queryByText(/need(s)? assigning/i)).not.toBeInTheDocument()
  })
})
