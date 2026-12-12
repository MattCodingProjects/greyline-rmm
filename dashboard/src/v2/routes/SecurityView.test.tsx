import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { screen } from '@testing-library/dom'
import { MemoryRouter } from 'react-router-dom'
import * as api from '../../api'

vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({ state: { companies: [], clients: [], alerts: [] } }),
}))
vi.mock('../providers/AuthProvider', () => ({
  useAuth: () => ({
    user: { email: 'x@greyline', role: 'operator' }, authChecked: true,
    signIn: vi.fn(), signOut: vi.fn(), refreshUser: vi.fn(),
  }),
}))

import { SecurityView } from './SecurityView'

describe('SecurityView', () => {
  it('renders header + both sub-panels', async () => {
    vi.spyOn(api, 'verifyAudit').mockResolvedValue({
      internal: { ok: true, brokenAtSeq: null },
      anchored: { ok: true, configured: true, source: 'psr', checked: 12, reason: null, tamperAtSeq: null },
    })
    render(<MemoryRouter><SecurityView /></MemoryRouter>)
    expect(screen.getByText(/^Security$/)).toBeInTheDocument()
    expect(screen.getByText(/firewall off/i)).toBeInTheDocument()
    expect(screen.getAllByText(/security alerts/i).length).toBeGreaterThan(0)
    expect(await screen.findByText(/anchored to PSR/i)).toBeInTheDocument()
  })
})
