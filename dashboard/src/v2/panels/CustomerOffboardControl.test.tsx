import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { CustomerOffboardControl } from './CustomerOffboardControl'
import * as api from '../../api'
import * as AuthMod from '../providers/AuthProvider'
import * as dispatch from '../lib/operatorDispatch'

vi.mock('../../api', () => ({ apiFetch: vi.fn() }))

const company = { id: 'co-1', name: 'Old Corp' }
const devices = [
  { id: 'c-1', name: 'PC One', status: 'online' },
  { id: 'c-2', name: 'PC Two', status: 'offline' },
]

function mockAuth(role: string) {
  vi.spyOn(AuthMod, 'useAuth').mockReturnValue({
    user: { email: 'x@greyline', role }, authChecked: true,
    signIn: vi.fn(), signOut: vi.fn(), refreshUser: vi.fn(),
  } as any)
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(dispatch, 'buildOperatorProvenance').mockResolvedValue(null)
})

describe('CustomerOffboardControl', () => {
  it('renders nothing for non-admins', () => {
    mockAuth('operator')
    const { container } = render(<MemoryRouter><CustomerOffboardControl company={company} devices={devices} /></MemoryRouter>)
    expect(container.innerHTML).toBe('')
  })

  it('states the device count and cut list before confirming', async () => {
    mockAuth('admin')
    render(<MemoryRouter><CustomerOffboardControl company={company} devices={devices} /></MemoryRouter>)
    await userEvent.click(screen.getByRole('button', { name: /offboard customer…/i }))
    expect(screen.getByText(/2 devices/i)).toBeInTheDocument()
    expect(screen.getByText(/whatsapp/i)).toBeInTheDocument()
  })

  it('POSTs the exact confirmName and signs stops only for online devices', async () => {
    mockAuth('admin')
    vi.mocked(dispatch.buildOperatorProvenance).mockResolvedValue({
      actionId: 'sig-1', provenance: { signer: 'operator', keyId: 'k', issuedAt: 1, sig: 's' },
    } as any)
    const apiFetch = vi.mocked(api.apiFetch)
    apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, results: [], company: { orchestratorTokensRevoked: 1, enrollmentCodesRevoked: 0, psrDeregistered: true }, tombstoneId: 't', warnings: [] }),
    } as any)
    render(<MemoryRouter><CustomerOffboardControl company={company} devices={devices} /></MemoryRouter>)
    await userEvent.click(screen.getByRole('button', { name: /offboard customer…/i }))
    await userEvent.type(screen.getByRole('textbox'), 'Old Corp')
    await userEvent.click(screen.getByRole('button', { name: /offboard old corp/i }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    const body = JSON.parse((apiFetch.mock.calls[0][1] as any).body)
    expect(body.confirmName).toBe('Old Corp')
    expect(Object.keys(body.stopProvenances)).toEqual(['c-1']) // online only
    expect(dispatch.buildOperatorProvenance).toHaveBeenCalledTimes(1)
    expect(dispatch.buildOperatorProvenance).toHaveBeenCalledWith('c-1', 'agent_decommission', {})
  })

  it('renders warnings from the response verbatim', async () => {
    mockAuth('admin')
    vi.mocked(api.apiFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, results: [], company: { orchestratorTokensRevoked: 0, enrollmentCodesRevoked: 0, psrDeregistered: false }, tombstoneId: 't', warnings: ['PSR deregister failed: HTTP 500 — re-run this decommission to retry'] }),
    } as any)
    render(<MemoryRouter><CustomerOffboardControl company={company} devices={devices} /></MemoryRouter>)
    await userEvent.click(screen.getByRole('button', { name: /offboard customer…/i }))
    await userEvent.type(screen.getByRole('textbox'), 'Old Corp')
    await userEvent.click(screen.getByRole('button', { name: /offboard old corp/i }))
    await waitFor(() => expect(screen.getByText(/PSR deregister failed/i)).toBeInTheDocument())
  })
})
