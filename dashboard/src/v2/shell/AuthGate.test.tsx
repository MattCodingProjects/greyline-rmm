import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { screen } from '@testing-library/dom'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthGate } from './AuthGate'
import * as AuthMod from '../providers/AuthProvider'

vi.mock('../auth/ForcedMfaEnrollment', () => ({
  ForcedMfaEnrollment: () => <div>forced enrollment</div>,
}))

describe('AuthGate', () => {
  it('renders children when authed', () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({
      user: { email: 'matt@example.com', role: 'admin', mfaEnabled: true },
      authChecked: true,
      signIn: () => {},
      signOut: async () => {},
      refreshUser: async () => {},
    })
    render(
      <MemoryRouter initialEntries={['/secret']}>
        <Routes>
          <Route
            path="/secret"
            element={
              <AuthGate>
                <div>secret content</div>
              </AuthGate>
            }
          />
          <Route path="/login" element={<div>login page</div>} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByText('secret content')).toBeInTheDocument()
  })

  it('redirects to /login when unauthed', () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({
      user: null,
      authChecked: true,
      signIn: () => {},
      signOut: async () => {},
      refreshUser: async () => {},
    })
    render(
      <MemoryRouter initialEntries={['/secret']}>
        <Routes>
          <Route
            path="/secret"
            element={
              <AuthGate>
                <div>secret content</div>
              </AuthGate>
            }
          />
          <Route path="/login" element={<div>login page</div>} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.queryByText('secret content')).not.toBeInTheDocument()
    expect(screen.getByText('login page')).toBeInTheDocument()
  })

  it('shows forced enrollment for an admin without MFA', () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({
      user: { email: 'matt@example.com', role: 'admin', mfaEnabled: false },
      authChecked: true,
      signIn: () => {},
      signOut: async () => {},
      refreshUser: async () => {},
    })
    render(
      <MemoryRouter initialEntries={['/secret']}>
        <Routes>
          <Route path="/secret" element={<AuthGate><div>secret content</div></AuthGate>} />
          <Route path="/login" element={<div>login page</div>} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByText('forced enrollment')).toBeInTheDocument()
    expect(screen.queryByText('secret content')).not.toBeInTheDocument()
  })

  it('shows forced enrollment for an operator without MFA', () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({
      user: { email: 'op@example.com', role: 'operator', mfaEnabled: false },
      authChecked: true,
      signIn: () => {},
      signOut: async () => {},
      refreshUser: async () => {},
    })
    render(
      <MemoryRouter initialEntries={['/secret']}>
        <Routes>
          <Route path="/secret" element={<AuthGate><div>secret content</div></AuthGate>} />
          <Route path="/login" element={<div>login page</div>} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByText('forced enrollment')).toBeInTheDocument()
    expect(screen.queryByText('secret content')).not.toBeInTheDocument()
  })

  it('renders children for an admin with MFA enabled', () => {
    vi.spyOn(AuthMod, 'useAuth').mockReturnValue({
      user: { email: 'matt@example.com', role: 'admin', mfaEnabled: true },
      authChecked: true,
      signIn: () => {},
      signOut: async () => {},
      refreshUser: async () => {},
    })
    render(
      <MemoryRouter initialEntries={['/secret']}>
        <Routes>
          <Route path="/secret" element={<AuthGate><div>secret content</div></AuthGate>} />
          <Route path="/login" element={<div>login page</div>} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByText('secret content')).toBeInTheDocument()
  })
})
