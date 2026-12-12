import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { UnassignedView } from './UnassignedView'

vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({
    state: {
      clients: [
        { id: 'c-1', name: 'JANE-PC', ownerName: 'Jane', status: 'online' },
        { id: 'c-2', name: 'BOB-PC', companyId: 'co-1', status: 'online' },
      ],
      companies: [{ id: 'co-1', name: 'Acme Bank' }],
      liveMetrics: {}, alerts: [], connected: true,
    },
    dispatch: vi.fn(),
  }),
}))
vi.mock('../../api', () => ({ apiFetch: vi.fn() }))

describe('UnassignedView', () => {
  it('lists only unassigned devices with a reassign control', () => {
    render(<MemoryRouter><UnassignedView /></MemoryRouter>)
    expect(screen.getByText('JANE-PC')).toBeInTheDocument()
    expect(screen.queryByText('BOB-PC')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /change customer/i }).length).toBe(1)
  })
})
