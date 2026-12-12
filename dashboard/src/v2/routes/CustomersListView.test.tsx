import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../hooks/useCustomerLastActions', () => ({
  useCustomerLastActions: vi.fn(),
}))
vi.mock('../hooks/useUrlFilters', async () => {
  const real = await vi.importActual<typeof import('../hooks/useUrlFilters')>('../hooks/useUrlFilters')
  return { ...real, useCustomersUrlFilters: vi.fn() }
})
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({
    state: {
      companies: [{ id: 'acme', name: 'Acme Bank' }],
      clients: [{ id: 'c-a1', companyId: 'acme', name: 'Acme-1', status: 'online' }],
      alerts: [],
    },
  }),
}))

import { useCustomersUrlFilters } from '../hooks/useUrlFilters'
import { useCustomerLastActions } from '../hooks/useCustomerLastActions'
import { CustomersListView } from './CustomersListView'

describe('CustomersListView', () => {
  const setFilter = vi.fn()
  const clearAll = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    ;(useCustomersUrlFilters as any).mockReturnValue({
      filter: { q: '', sort: 'severity' },
      setFilter,
      clearAll,
    })
    ;(useCustomerLastActions as any).mockReturnValue({
      lastActionByCompanyId: { acme: 1_000_000 },
      loading: false,
      error: null,
      refetch: vi.fn(),
    })
  })

  it('renders toolbar and customer cards', () => {
    render(<MemoryRouter><CustomersListView /></MemoryRouter>)
    expect(screen.getByPlaceholderText(/search customers/i)).toBeInTheDocument()
    expect(screen.getByText('Acme Bank')).toBeInTheDocument()
  })

  it('typing search calls setFilter with q', () => {
    render(<MemoryRouter><CustomersListView /></MemoryRouter>)
    fireEvent.change(screen.getByPlaceholderText(/search customers/i), { target: { value: 'acme' } })
    expect(setFilter).toHaveBeenCalledWith(expect.objectContaining({ q: 'acme' }))
  })

  it('shows no-search-matches when filtered query has no matches', () => {
    ;(useCustomersUrlFilters as any).mockReturnValue({
      filter: { q: 'banana', sort: 'severity' },
      setFilter, clearAll,
    })
    render(<MemoryRouter><CustomersListView /></MemoryRouter>)
    expect(screen.getByText(/no customers match ['"]banana['"]/i)).toBeInTheDocument()
  })
})
