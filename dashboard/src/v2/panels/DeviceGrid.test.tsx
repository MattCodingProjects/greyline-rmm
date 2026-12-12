import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { DeviceGrid } from './DeviceGrid'

vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({
    state: {
      clients: [
        { id: 'c-1', name: 'JANE-PC', companyId: 'co-1', status: 'online', ownerName: 'Jane Smith' },
        { id: 'c-2', name: 'BOB-PC', companyId: 'co-1', status: 'offline' },
      ],
      liveMetrics: {},
      companies: [], alerts: [], connected: true,
    },
    dispatch: vi.fn(),
  }),
}))

function renderGrid() {
  return render(<MemoryRouter><DeviceGrid companyId="co-1" /></MemoryRouter>)
}

describe('DeviceGrid owner', () => {
  it('shows the owner name when present', () => {
    renderGrid()
    expect(screen.getByText('Jane Smith')).toBeInTheDocument()
  })
  it('renders a device without an owner without crashing', () => {
    renderGrid()
    expect(screen.getByText('BOB-PC')).toBeInTheDocument()
  })
})
