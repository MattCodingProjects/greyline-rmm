import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { screen } from '@testing-library/dom'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({
    state: {
      companies: [{ id: 'acme', name: 'Acme Bank' }],
      clients: [{ id: 'c-matt', companyId: 'acme', name: 'JaredPC', status: 'online' }],
      alerts: [
        { id: 'a-1', clientId: 'c-matt', severity: 'WARNING', resolved: false, type: 'disk_low', timestamp: Date.now() },
        { id: 'a-2', clientId: 'c-other', severity: 'CRITICAL', resolved: false, type: 'cpu_pegged', timestamp: Date.now() },
        { id: 'a-3', clientId: 'c-matt', severity: 'INFO', resolved: true, type: 'updated', timestamp: Date.now() },
      ],
    },
  }),
}))

import { DeviceAlertsList } from './DeviceAlertsList'

describe('DeviceAlertsList', () => {
  it('renders only unresolved alerts for the given clientId', () => {
    render(<MemoryRouter><DeviceAlertsList clientId="c-matt" /></MemoryRouter>)
    expect(screen.getByText(/disk_low/)).toBeInTheDocument()
    expect(screen.queryByText(/cpu_pegged/)).not.toBeInTheDocument()
    expect(screen.queryByText(/^updated$/)).not.toBeInTheDocument()
  })

  it('shows count in panel title', () => {
    render(<MemoryRouter><DeviceAlertsList clientId="c-matt" /></MemoryRouter>)
    expect(screen.getByText(/device alerts · 1 open/i)).toBeInTheDocument()
  })

  it('shows empty state when no unresolved alerts', () => {
    render(<MemoryRouter><DeviceAlertsList clientId="c-noalert" /></MemoryRouter>)
    expect(screen.getByText(/no open alerts on this device/i)).toBeInTheDocument()
  })
})
