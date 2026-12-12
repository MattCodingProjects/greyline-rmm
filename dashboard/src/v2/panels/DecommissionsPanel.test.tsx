import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DecommissionsPanel } from './DecommissionsPanel'
import * as api from '../../api'
import * as AuthMod from '../providers/AuthProvider'

vi.mock('../../api', () => ({ apiFetch: vi.fn() }))

const tombs = [
  { id: 't-1', kind: 'device', clientId: 'c-old', displayName: 'Old PC', decommissionedAt: 1752700000000, decommissionedBy: 'admin@greyline', warnings: ['device offline — blocked, not stopped'] },
  { id: 't-2', kind: 'company', companyId: 'co-1', displayName: 'Old Corp', decommissionedAt: 1752700000000, decommissionedBy: 'admin@greyline', warnings: [] },
]

function mockAuth(role: string) {
  vi.spyOn(AuthMod, 'useAuth').mockReturnValue({
    user: { email: 'x@greyline', role }, authChecked: true,
    signIn: vi.fn(), signOut: vi.fn(), refreshUser: vi.fn(),
  } as any)
}

beforeEach(() => vi.restoreAllMocks())

describe('DecommissionsPanel', () => {
  it('renders nothing for non-admins', () => {
    mockAuth('operator')
    const { container } = render(<DecommissionsPanel />)
    expect(container.innerHTML).toBe('')
  })

  it('lists tombstones with kind, name, and warnings', async () => {
    mockAuth('admin')
    vi.mocked(api.apiFetch).mockResolvedValue({ ok: true, json: async () => tombs } as any)
    render(<DecommissionsPanel />)
    await waitFor(() => expect(screen.getByText('Old PC')).toBeInTheDocument())
    expect(screen.getByText('Old Corp')).toBeInTheDocument()
    expect(screen.getByText(/blocked, not stopped/i)).toBeInTheDocument()
  })

  it('lift requires a second confirming click and DELETEs then refreshes', async () => {
    mockAuth('admin')
    const apiFetch = vi.mocked(api.apiFetch)
    apiFetch.mockResolvedValueOnce({ ok: true, json: async () => tombs } as any)     // initial GET
    apiFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) } as any) // DELETE
    apiFetch.mockResolvedValueOnce({ ok: true, json: async () => [tombs[1]] } as any)     // refresh GET
    render(<DecommissionsPanel />)
    await waitFor(() => expect(screen.getByText('Old PC')).toBeInTheDocument())
    const liftButtons = screen.getAllByRole('button', { name: /lift block/i })
    await userEvent.click(liftButtons[0])
    await userEvent.click(screen.getByRole('button', { name: /confirm lift/i }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/decommissions/t-1', expect.objectContaining({ method: 'DELETE' })))
    await waitFor(() => expect(screen.queryByText('Old PC')).not.toBeInTheDocument())
  })

  it('shows "Retry external cleanup" on company rows only, and clicking it re-POSTs the decommission', async () => {
    mockAuth('admin')
    const apiFetch = vi.mocked(api.apiFetch)
    apiFetch.mockResolvedValueOnce({ ok: true, json: async () => tombs } as any) // initial GET
    apiFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, warnings: [] }) } as any) // retry POST
    apiFetch.mockResolvedValueOnce({ ok: true, json: async () => tombs } as any) // refresh GET
    render(<DecommissionsPanel />)
    await waitFor(() => expect(screen.getByText('Old Corp')).toBeInTheDocument())
    // exactly one retry button — the device tombstone row must NOT get one
    const retryButtons = screen.getAllByRole('button', { name: /retry external cleanup/i })
    expect(retryButtons).toHaveLength(1)
    await userEvent.click(retryButtons[0])
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/api/companies/co-1/decommission', expect.objectContaining({ method: 'POST' })),
    )
    const urls = apiFetch.mock.calls.map(([url]) => url)
    const postIdx = urls.indexOf('/api/companies/co-1/decommission')
    const call = apiFetch.mock.calls[postIdx]
    expect(JSON.parse((call[1] as any).body)).toEqual({ confirmName: 'Old Corp' })
    // the list was refreshed after a successful retry
    await waitFor(() => {
      const after = vi.mocked(api.apiFetch).mock.calls.map(([url]) => url)
      expect(after.slice(postIdx + 1)).toContain('/api/decommissions')
    })
  })

  it('renders a retry failure in the alert region', async () => {
    mockAuth('admin')
    const apiFetch = vi.mocked(api.apiFetch)
    apiFetch.mockResolvedValueOnce({ ok: true, json: async () => tombs } as any)
    apiFetch.mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ error: 'PSR unreachable' }) } as any)
    render(<DecommissionsPanel />)
    await waitFor(() => expect(screen.getByText('Old Corp')).toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: /retry external cleanup/i }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('PSR unreachable'))
  })

  it('shows an empty state', async () => {
    mockAuth('admin')
    vi.mocked(api.apiFetch).mockResolvedValue({ ok: true, json: async () => [] } as any)
    render(<DecommissionsPanel />)
    await waitFor(() => expect(screen.getByText(/nothing decommissioned/i)).toBeInTheDocument())
  })
})
