import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AlertActions } from './AlertActions'
import type { Alert, Client } from '../providers/fleetReducer'
import { apiFetch } from '../../api'
import { toast } from 'sonner'

// ── stable mocks ────────────────────────────────────────────────────────────
const client: Client = { id: 'c-1', name: 'MacBook', os: 'darwin', companyId: 'co-1', status: 'online' } as Client
vi.mock('../hooks/useClient', () => ({ useClient: () => client }))
vi.mock('./ActionDrawer', () => ({
  ActionDrawer: ({ open }: { open: boolean }) => (open ? <div>DRAWER OPEN</div> : null),
}))

// ── new mocks ────────────────────────────────────────────────────────────────
vi.mock('../../api', () => ({ apiFetch: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const navigate = vi.fn()
vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}))

// ── shared fixture ───────────────────────────────────────────────────────────
const alert = { id: 7, clientId: 'c-1', resolved: false } as unknown as Alert

const mockApiFetch = apiFetch as ReturnType<typeof vi.fn>
const mockToastSuccess = toast.success as ReturnType<typeof vi.fn>
const mockToastError = toast.error as ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
})

// ── tests ────────────────────────────────────────────────────────────────────
describe('AlertActions', () => {
  it('links to the offending device', () => {
    render(<MemoryRouter><AlertActions alert={alert} /></MemoryRouter>)
    const link = screen.getByRole('link', { name: /open device/i })
    expect(link).toHaveAttribute('href', '/devices/c-1')
  })

  it('opens the action drawer for the device', () => {
    render(<MemoryRouter><AlertActions alert={alert} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /run action/i }))
    expect(screen.getByText('DRAWER OPEN')).toBeInTheDocument()
  })

  it('Mark resolved calls PATCH /api/alerts/:id/resolve and toasts success', async () => {
    mockApiFetch.mockResolvedValue({ ok: true, status: 200 })
    render(<MemoryRouter><AlertActions alert={alert} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /mark resolved/i }))
    await waitFor(() => expect(mockToastSuccess).toHaveBeenCalled())
    expect(mockApiFetch).toHaveBeenCalledWith(
      '/api/alerts/7/resolve',
      expect.objectContaining({ method: 'PATCH' }),
    )
    expect(mockToastSuccess).toHaveBeenCalledWith('Alert resolved')
  })

  it('Delete calls DELETE /api/alerts/:id then navigates home', async () => {
    mockApiFetch.mockResolvedValue({ ok: true, status: 200 })
    render(<MemoryRouter><AlertActions alert={alert} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /delete/i }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/'))
    expect(mockApiFetch).toHaveBeenCalledWith(
      '/api/alerts/7',
      expect.objectContaining({ method: 'DELETE' }),
    )
    expect(mockToastSuccess).toHaveBeenCalledWith('Alert deleted')
  })

  it('Mark resolved shows error toast on failure', async () => {
    mockApiFetch.mockResolvedValue({ ok: false, status: 500 })
    render(<MemoryRouter><AlertActions alert={alert} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /mark resolved/i }))
    await waitFor(() => expect(mockToastError).toHaveBeenCalled())
    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('Resolve failed'))
  })
})
