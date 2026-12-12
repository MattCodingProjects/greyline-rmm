import { render } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { ActionsToolbar } from './ActionsToolbar'

// Stub useCompanies + useFleet to provide deterministic options
vi.mock('../hooks/useCompanies', () => ({
  useCompanies: () => [{ id: 'acme', name: 'Acme Bank', severity: 'INFO' }],
}))
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({ state: { clients: [{ id: 'c-matt', name: 'Matt MacBook', companyId: 'acme' }], companies: [{ id: 'acme', name: 'Acme Bank' }] } }),
}))

const baseProps = {
  filter: { limit: 50 } as any,
  onChange: vi.fn(),
  onClearAll: vi.fn(),
  totalMatched: 0,
  totalSelected: 0,
  onToggleSelectAll: vi.fn(),
  hasNonDefaultFilters: false,
}

function mount(propOverrides: Partial<typeof baseProps> = {}) {
  return render(
    <MemoryRouter>
      <ActionsToolbar {...baseProps} {...propOverrides} />
    </MemoryRouter>,
  )
}

describe('ActionsToolbar', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders search input + 5 filter dropdown triggers + select-all checkbox', () => {
    mount()
    expect(screen.getByPlaceholderText(/search/i)).toBeInTheDocument()
    // Five dropdowns rendered as buttons — default labels include "All statuses", "All types", "All customers", "All devices", "Last 24 hours"
    expect(screen.getByRole('button', { name: /all statuses/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /all types/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /all customers/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /all devices/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /last 24 hours/i })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /select all/i })).toBeInTheDocument()
  })

  it('typing in search invokes onChange with q', () => {
    mount()
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'music' } })
    expect(baseProps.onChange).toHaveBeenCalledWith(expect.objectContaining({ q: 'music' }))
  })

  it('select-all checkbox invokes onToggleSelectAll', () => {
    mount()
    fireEvent.click(screen.getByRole('checkbox', { name: /select all/i }))
    expect(baseProps.onToggleSelectAll).toHaveBeenCalled()
  })

  it('shows "Clear all filters" when hasNonDefaultFilters is true', () => {
    mount({ hasNonDefaultFilters: true })
    expect(screen.getByRole('button', { name: /clear all filters/i })).toBeInTheDocument()
  })

  it('hides "Clear all filters" when no filters non-default', () => {
    mount({ hasNonDefaultFilters: false })
    expect(screen.queryByRole('button', { name: /clear all filters/i })).not.toBeInTheDocument()
  })
})
