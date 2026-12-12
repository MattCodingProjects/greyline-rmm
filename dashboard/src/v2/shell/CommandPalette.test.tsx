import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { CommandPalette } from './CommandPalette'

const navigate = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }))
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({
    state: {
      clients: [
        { id: 'c-1', name: 'MacBook', status: 'online' },
        { id: 'c-2', name: 'WinBox', status: 'offline' },
      ],
      companies: [{ id: 'co-1', name: 'Acme Corp' }],
    },
  }),
}))

beforeEach(() => { navigate.mockReset() })

function open() {
  const onOpenChange = vi.fn()
  render(<CommandPalette open onOpenChange={onOpenChange} />)
  return { onOpenChange }
}

describe('CommandPalette', () => {
  it('lists devices and customers', () => {
    open()
    expect(screen.getByText('MacBook')).toBeInTheDocument()
    expect(screen.getByText('WinBox')).toBeInTheDocument()
    expect(screen.getByText('Acme Corp')).toBeInTheDocument()
  })

  it('filters by query', () => {
    open()
    fireEvent.change(screen.getByPlaceholderText(/search devices and customers/i), { target: { value: 'mac' } })
    expect(screen.getByText('MacBook')).toBeInTheDocument()
    expect(screen.queryByText('WinBox')).not.toBeInTheDocument()
    expect(screen.queryByText('Acme Corp')).not.toBeInTheDocument()
  })

  it('navigates to a device on click and closes', () => {
    const { onOpenChange } = open()
    fireEvent.click(screen.getByText('MacBook'))
    expect(navigate).toHaveBeenCalledWith('/devices/c-1')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('navigates to the highlighted item on Enter', () => {
    open()
    const input = screen.getByPlaceholderText(/search devices and customers/i)
    fireEvent.change(input, { target: { value: 'acme' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(navigate).toHaveBeenCalledWith('/customers/co-1')
  })

  it('shows an empty state when nothing matches', () => {
    open()
    fireEvent.change(screen.getByPlaceholderText(/search devices and customers/i), { target: { value: 'zzzzz' } })
    expect(screen.getByText(/no matches/i)).toBeInTheDocument()
  })
})
