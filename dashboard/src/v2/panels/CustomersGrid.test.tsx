import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'
import { MemoryRouter } from 'react-router-dom'
import { CustomersGrid } from './CustomersGrid'

const baseCustomer = {
  id: 'acme',
  name: 'Acme Bank',
  worstSeverity: null as null | 'CRITICAL' | 'WARNING' | 'INFO',
  alertCounts: { CRITICAL: 0, WARNING: 0, INFO: 0 },
  totalDevices: 1,
  onlineDevices: 1,
  lastActionAt: Date.now(),
}

function mount(propOverrides: Partial<Parameters<typeof CustomersGrid>[0]> = {}) {
  return render(
    <MemoryRouter>
      <CustomersGrid
        customers={[]}
        loading={false}
        emptyVariant="no-data"
        currentSearch=""
        onClearFilters={() => {}}
        {...propOverrides}
      />
    </MemoryRouter>,
  )
}

describe('CustomersGrid', () => {
  it('shows "Loading…" when loading and no data yet', () => {
    mount({ loading: true, customers: [] })
    expect(screen.getByText(/loading/i)).toBeInTheDocument()
  })

  it('shows "No customers connected" for no-data when not loading', () => {
    mount({ customers: [], emptyVariant: 'no-data' })
    expect(screen.getByText(/no customers connected/i)).toBeInTheDocument()
  })

  it('shows "No customers match" with quoted query for no-search-matches', () => {
    mount({ customers: [], emptyVariant: 'no-search-matches', currentSearch: 'banana' })
    expect(screen.getByText(/no customers match ['"]banana['"]/i)).toBeInTheDocument()
  })

  it('renders one card per customer', () => {
    mount({ customers: [
      { ...baseCustomer, id: 'acme', name: 'Acme Bank' },
      { ...baseCustomer, id: 'grey', name: 'Greyline Group' },
    ] })
    expect(screen.getByText('Acme Bank')).toBeInTheDocument()
    expect(screen.getByText('Greyline Group')).toBeInTheDocument()
  })

  it('Clear search button invokes onClearFilters', () => {
    const onClearFilters = vi.fn()
    mount({ customers: [], emptyVariant: 'no-search-matches', currentSearch: 'banana', onClearFilters })
    fireEvent.click(screen.getByRole('button', { name: /clear search/i }))
    expect(onClearFilters).toHaveBeenCalled()
  })
})
