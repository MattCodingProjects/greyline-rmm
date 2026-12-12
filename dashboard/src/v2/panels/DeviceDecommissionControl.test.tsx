import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { DeviceDecommissionControl } from './DeviceDecommissionControl'
import * as api from '../../api'
import * as AuthMod from '../providers/AuthProvider'
import * as dispatch from '../lib/operatorDispatch'

vi.mock('../../api', () => ({ apiFetch: vi.fn() }))

const client = { id: 'c-old', name: 'Old PC', status: 'offline' }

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

function renderPanel(c = client) {
  return render(<MemoryRouter><DeviceDecommissionControl client={c} /></MemoryRouter>)
}

describe('DeviceDecommissionControl', () => {
  it('renders nothing for non-admins', () => {
    mockAuth('operator')
    const { container } = renderPanel()
    expect(container.innerHTML).toBe('')
  })

  it('keeps the confirm button disabled until the typed name matches exactly', async () => {
    mockAuth('admin')
    renderPanel()
    await userEvent.click(screen.getByRole('button', { name: /decommission…/i }))
    const btn = screen.getByRole('button', { name: /decommission device/i })
    expect(btn).toBeDisabled()
    await userEvent.type(screen.getByRole('textbox'), 'old pc')
    expect(btn).toBeDisabled()
    await userEvent.clear(screen.getByRole('textbox'))
    await userEvent.type(screen.getByRole('textbox'), 'Old PC')
    expect(btn).toBeEnabled()
  })

  it('POSTs confirmName and renders the result checklist + warnings', async () => {
    mockAuth('admin')
    const apiFetch = vi.mocked(api.apiFetch)
    apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true, tombstoneId: 't-1',
        results: [{ clientId: 'c-old', name: 'Old PC', stopped: false, tokensRevoked: 1, purged: true, warnings: ['device offline — blocked, not stopped'] }],
        warnings: ['device offline — blocked, not stopped'],
      }),
    } as any)
    renderPanel()
    await userEvent.click(screen.getByRole('button', { name: /decommission…/i }))
    await userEvent.type(screen.getByRole('textbox'), 'Old PC')
    await userEvent.click(screen.getByRole('button', { name: /decommission device/i }))
    await waitFor(() => expect(screen.getByText(/blocked from reconnecting/i)).toBeInTheDocument())
    const [url, opts] = apiFetch.mock.calls[0]
    expect(url).toBe('/api/clients/c-old/decommission')
    expect(JSON.parse((opts as any).body).confirmName).toBe('Old PC')
    expect(screen.getByText(/device offline — blocked, not stopped/i)).toBeInTheDocument()
  })

  it('includes stopProvenance in the POST body when a signing key is enrolled', async () => {
    mockAuth('admin')
    const signed = { actionId: 'sig-1', provenance: { signer: 'operator' as const, keyId: 'k', issuedAt: 1, sig: 's' } }
    const buildOperatorProvenance = vi.mocked(dispatch.buildOperatorProvenance)
    buildOperatorProvenance.mockResolvedValue(signed)
    const apiFetch = vi.mocked(api.apiFetch)
    apiFetch.mockClear()
    apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true, tombstoneId: 't-1',
        results: [{ clientId: 'c-old', name: 'Old PC', stopped: true, tokensRevoked: 1, purged: true, warnings: [] }],
        warnings: [],
      }),
    } as any)
    renderPanel()
    await userEvent.click(screen.getByRole('button', { name: /decommission…/i }))
    await userEvent.type(screen.getByRole('textbox'), 'Old PC')
    await userEvent.click(screen.getByRole('button', { name: /decommission device/i }))
    await waitFor(() => expect(screen.getByText(/blocked from reconnecting/i)).toBeInTheDocument())
    expect(buildOperatorProvenance).toHaveBeenCalledWith('c-old', 'agent_decommission', {})
    const [, opts] = apiFetch.mock.calls[apiFetch.mock.calls.length - 1]
    const body = JSON.parse((opts as any).body)
    expect(body.confirmName).toBe('Old PC')
    expect(body.stopProvenance).toEqual(signed)
  })

  it('shows the server error on failure', async () => {
    mockAuth('admin')
    vi.mocked(api.apiFetch).mockResolvedValue({
      ok: false, status: 400, json: async () => ({ error: "confirmName must exactly match 'Old PC'" }),
    } as any)
    renderPanel()
    await userEvent.click(screen.getByRole('button', { name: /decommission…/i }))
    await userEvent.type(screen.getByRole('textbox'), 'Old PC')
    await userEvent.click(screen.getByRole('button', { name: /decommission device/i }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/confirmName/i))
  })
})
