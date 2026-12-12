import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SecuritySettings } from './SecuritySettings'
import * as AuthMod from '../providers/AuthProvider'
import * as auth from '../../auth.js'

vi.mock('../../auth.js', () => ({ disableMfa: vi.fn() }))
vi.mock('./MfaEnrollment', () => ({ MfaEnrollment: () => <div>enrollment wizard</div> }))
vi.mock('./OperatorKeyEnrollment', () => ({ OperatorKeyEnrollment: () => <div>operator key enrollment</div> }))

function mockUser(mfaEnabled: boolean) {
  vi.spyOn(AuthMod, 'useAuth').mockReturnValue({
    user: { email: 'matt@example.com', role: 'admin', mfaEnabled },
    authChecked: true,
    signIn: () => {},
    signOut: async () => {},
    refreshUser: vi.fn(),
  })
}

describe('SecuritySettings', () => {
  beforeEach(() => vi.clearAllMocks())

  it('offers enrollment when MFA is disabled', () => {
    mockUser(false)
    render(<SecuritySettings />)
    expect(screen.getByText('enrollment wizard')).toBeInTheDocument()
  })

  it('shows operator key enrollment regardless of MFA state', () => {
    mockUser(true)
    const { unmount } = render(<SecuritySettings />)
    expect(screen.getByText('operator key enrollment')).toBeInTheDocument()
    unmount()

    mockUser(false)
    render(<SecuritySettings />)
    expect(screen.getByText('operator key enrollment')).toBeInTheDocument()
  })

  it('shows enabled status and disables MFA with a code', async () => {
    const user = userEvent.setup()
    mockUser(true)
    auth.disableMfa.mockResolvedValue({ ok: true })
    render(<SecuritySettings />)
    expect(screen.getByText(/two-factor authentication is on/i)).toBeInTheDocument()
    await user.type(screen.getByLabelText(/authentication code/i), '123456')
    await user.click(screen.getByRole('button', { name: /disable/i }))
    await waitFor(() => expect(auth.disableMfa).toHaveBeenCalledWith('123456'))
  })

  it('shows error alert when disable fails', async () => {
    const user = userEvent.setup()
    mockUser(true)
    auth.disableMfa.mockRejectedValue(new Error('invalid code'))
    render(<SecuritySettings />)
    await user.type(screen.getByLabelText(/authentication code/i), '000000')
    await user.click(screen.getByRole('button', { name: /disable/i }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('invalid code'))
  })
})
