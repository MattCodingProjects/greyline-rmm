import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { screen } from '@testing-library/dom'

vi.mock('../hooks/useActions', () => ({
  useActions: vi.fn(),
}))
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({
    state: {
      companies: [{ id: 'acme', name: 'Acme Bank' }],
      clients: [{ id: 'c-matt', companyId: 'acme', name: 'JaredPC', status: 'online' }],
      alerts: [],
    },
  }),
}))

import { useActions } from '../hooks/useActions'
import { DeviceActionsLog } from './DeviceActionsLog'

describe('DeviceActionsLog', () => {
  it('passes clientId and limit=20 to useActions', () => {
    ;(useActions as any).mockReturnValue({ actions: [], loading: false, error: null, refetch: vi.fn() })
    render(<DeviceActionsLog clientId="c-matt" />)
    expect(useActions).toHaveBeenCalledWith(expect.objectContaining({ clientId: 'c-matt', limit: 20 }))
  })

  it('renders action rows when present', () => {
    ;(useActions as any).mockReturnValue({
      actions: [
        { id: 'act-1', clientId: 'c-matt', type: 'reboot', payload: {}, status: 'success', dispatchedAt: Date.now() },
      ],
      loading: false, error: null, refetch: vi.fn(),
    })
    render(<DeviceActionsLog clientId="c-matt" />)
    expect(screen.getByText('reboot')).toBeInTheDocument()
  })

  it('shows empty state when no actions', () => {
    ;(useActions as any).mockReturnValue({ actions: [], loading: false, error: null, refetch: vi.fn() })
    render(<DeviceActionsLog clientId="c-matt" />)
    expect(screen.getByText(/no actions dispatched on this device/i)).toBeInTheDocument()
  })
})
