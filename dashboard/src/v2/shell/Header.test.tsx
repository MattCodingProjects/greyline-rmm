import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Header } from './Header'

vi.mock('../providers/AuthProvider', () => ({
  useAuth: () => ({ user: { email: 'op@example.com' }, signOut: vi.fn() }),
}))
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({ state: { clients: [], companies: [], connected: true } }),
}))
vi.mock('./CommandPalette', () => ({
  CommandPalette: ({ open }: { open: boolean }) => (open ? <div>PALETTE OPEN</div> : null),
}))

describe('Header', () => {
  it('opens the command palette from the search button', () => {
    render(<MemoryRouter><Header /></MemoryRouter>)
    expect(screen.queryByText('PALETTE OPEN')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /search/i }))
    expect(screen.getByText('PALETTE OPEN')).toBeInTheDocument()
  })

  it('opens the command palette on Cmd/Ctrl+K', () => {
    render(<MemoryRouter><Header /></MemoryRouter>)
    expect(screen.queryByText('PALETTE OPEN')).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(screen.getByText('PALETTE OPEN')).toBeInTheDocument()
  })
})
