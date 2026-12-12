import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MfaEnrollment } from './MfaEnrollment'
import * as auth from '../../auth.js'

vi.mock('../../auth.js', () => ({ setupMfa: vi.fn(), enableMfa: vi.fn() }))
// Avoid rendering the real QR canvas/svg in jsdom.
vi.mock('qrcode.react', () => ({ QRCodeSVG: () => <svg data-testid="qr" /> }))

describe('MfaEnrollment', () => {
  beforeEach(() => vi.clearAllMocks())

  it('runs setup -> verify -> backup codes -> onEnrolled', async () => {
    const user = userEvent.setup()
    auth.setupMfa.mockResolvedValue({ secret: 'ABCD1234', otpauthUrl: 'otpauth://totp/x' })
    auth.enableMfa.mockResolvedValue({ backupCodes: ['code-1', 'code-2', 'code-3'] })
    const onEnrolled = vi.fn()
    render(<MfaEnrollment onEnrolled={onEnrolled} />)

    // setup step shows the manual secret
    expect(await screen.findByText(/ABCD1234/)).toBeInTheDocument()

    // verify
    await user.type(screen.getByLabelText(/authentication code/i), '123456')
    await user.click(screen.getByRole('button', { name: /verify|enable/i }))
    await waitFor(() => expect(auth.enableMfa).toHaveBeenCalledWith('123456'))

    // backup codes shown once
    expect(await screen.findByText('code-1')).toBeInTheDocument()
    expect(screen.getByText('code-2')).toBeInTheDocument()

    // confirm saved -> onEnrolled
    await user.click(screen.getByRole('button', { name: /saved|done|continue/i }))
    expect(onEnrolled).toHaveBeenCalled()
  })

  it('shows an error when setup fails', async () => {
    auth.setupMfa.mockRejectedValue(new Error('session expired'))
    render(<MfaEnrollment onEnrolled={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/session expired/i)
  })

  it('shows an inline error on an invalid code', async () => {
    const user = userEvent.setup()
    auth.setupMfa.mockResolvedValue({ secret: 'ABCD1234', otpauthUrl: 'otpauth://totp/x' })
    auth.enableMfa.mockRejectedValue(Object.assign(new Error('invalid code'), { status: 401 }))
    render(<MfaEnrollment onEnrolled={vi.fn()} />)
    await screen.findByText(/ABCD1234/)
    await user.type(screen.getByLabelText(/authentication code/i), '000000')
    await user.click(screen.getByRole('button', { name: /verify|enable/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid code/i)
  })
})
