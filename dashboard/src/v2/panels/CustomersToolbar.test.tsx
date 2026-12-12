import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'
import { MemoryRouter } from 'react-router-dom'
import { CustomersToolbar } from './CustomersToolbar'

const baseProps = {
  filter: { q: '', sort: 'severity' as const },
  onChange: vi.fn(),
  hasNonDefaultFilters: false,
  onClearAll: vi.fn(),
}

function mount(overrides: Partial<typeof baseProps> = {}) {
  return render(
    <MemoryRouter>
      <CustomersToolbar {...baseProps} {...overrides} />
    </MemoryRouter>,
  )
}

describe('CustomersToolbar', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders search input and sort dropdown trigger', () => {
    mount()
    expect(screen.getByPlaceholderText(/search customers/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /severity/i })).toBeInTheDocument()
  })

  it('typing in search invokes onChange with q', () => {
    mount()
    fireEvent.change(screen.getByPlaceholderText(/search customers/i), { target: { value: 'acme' } })
    expect(baseProps.onChange).toHaveBeenCalledWith(expect.objectContaining({ q: 'acme' }))
  })

  it('shows "Clear all" link when hasNonDefaultFilters is true', () => {
    mount({ hasNonDefaultFilters: true })
    expect(screen.getByRole('button', { name: /clear all/i })).toBeInTheDocument()
  })

  it('hides "Clear all" link when hasNonDefaultFilters is false', () => {
    mount({ hasNonDefaultFilters: false })
    expect(screen.queryByRole('button', { name: /clear all/i })).not.toBeInTheDocument()
  })
})
