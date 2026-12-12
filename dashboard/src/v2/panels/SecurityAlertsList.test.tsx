import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../providers/FleetProvider', () => ({
  useFleet: vi.fn(),
}))
vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { useFleet } from '../providers/FleetProvider'
import { apiFetch } from '../../api'
import { toast } from 'sonner'
import { SecurityAlertsList } from './SecurityAlertsList'

function setFleet(alerts: any[]) {
  ;(useFleet as any).mockReturnValue({
    state: {
      companies: [{ id: 'co', name: 'Acme' }],
      clients: [{ id: 'c-a', companyId: 'co', name: 'A' }],
      alerts,
    },
  })
}

describe('SecurityAlertsList', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders only security-typed unresolved alerts', () => {
    setFleet([
      { id: 1, clientId: 'c-a', type: 'Firewall Disabled', resolved: false, severity: 'CRITICAL', timestamp: 1 },
      { id: 2, clientId: 'c-a', type: 'Critical Memory Usage', resolved: false, severity: 'WARNING', timestamp: 2 },
      { id: 3, clientId: 'c-a', type: 'Malware Process Detected', resolved: false, severity: 'CRITICAL', timestamp: 3 },
    ])
    render(<MemoryRouter><SecurityAlertsList /></MemoryRouter>)
    expect(screen.getByText(/Firewall Disabled/)).toBeInTheDocument()
    expect(screen.getByText(/Malware Process Detected/)).toBeInTheDocument()
    expect(screen.queryByText(/Critical Memory Usage/)).not.toBeInTheDocument()
  })

  it('shows empty state when no security alerts', () => {
    setFleet([
      { id: 1, clientId: 'c-a', type: 'Critical Memory Usage', resolved: false },
    ])
    render(<MemoryRouter><SecurityAlertsList /></MemoryRouter>)
    expect(screen.getByText(/no open security alerts/i)).toBeInTheDocument()
  })

  it('panel title shows count', () => {
    setFleet([
      { id: 1, clientId: 'c-a', type: 'Firewall Disabled', resolved: false, severity: 'CRITICAL', timestamp: 1 },
      { id: 2, clientId: 'c-a', type: 'Malware Process Detected', resolved: false, severity: 'CRITICAL', timestamp: 2 },
    ])
    render(<MemoryRouter><SecurityAlertsList /></MemoryRouter>)
    expect(screen.getByText(/security alerts · 2 open/i)).toBeInTheDocument()
  })

  it('Resolve button fires PATCH /api/alerts/:id/resolve', async () => {
    ;(apiFetch as any).mockResolvedValueOnce({ ok: true, status: 200 } as any)
    setFleet([
      { id: 1, clientId: 'c-a', type: 'Firewall Disabled', resolved: false, severity: 'CRITICAL', timestamp: 1 },
    ])
    render(<MemoryRouter><SecurityAlertsList /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /resolve/i }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    const [url, opts] = (apiFetch as any).mock.calls[0]
    expect(url).toBe('/api/alerts/1/resolve')
    expect(opts.method).toBe('PATCH')
    expect(toast.success).toHaveBeenCalled()
  })

  it('Resolve error surfaces via toast', async () => {
    ;(apiFetch as any).mockResolvedValueOnce({ ok: false, status: 500 } as any)
    setFleet([
      { id: 1, clientId: 'c-a', type: 'Firewall Disabled', resolved: false, severity: 'CRITICAL', timestamp: 1 },
    ])
    render(<MemoryRouter><SecurityAlertsList /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /resolve/i }))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
  })
})
