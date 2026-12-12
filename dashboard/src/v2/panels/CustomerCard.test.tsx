import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { screen } from '@testing-library/dom'
import { MemoryRouter } from 'react-router-dom'
import { CustomerCard } from './CustomerCard'

const base = {
  id: 'acme',
  name: 'Acme Bank',
  worstSeverity: null as null | 'CRITICAL' | 'WARNING' | 'INFO',
  alertCounts: { CRITICAL: 0, WARNING: 0, INFO: 0 },
  totalDevices: 3,
  onlineDevices: 3,
  lastActionAt: Date.now() - 120_000,
}

function mount(overrides: Partial<typeof base> = {}) {
  return render(
    <MemoryRouter>
      <CustomerCard customer={{ ...base, ...overrides }} />
    </MemoryRouter>,
  )
}

describe('CustomerCard', () => {
  it('renders name and devices ratio', () => {
    mount()
    expect(screen.getByText('Acme Bank')).toBeInTheDocument()
    expect(screen.getByText(/3\/3 devices/)).toBeInTheDocument()
  })

  it('shows "No open alerts" when all counts are zero', () => {
    mount()
    expect(screen.getByText(/no open alerts/i)).toBeInTheDocument()
  })

  it('shows pills for non-zero alert counts and hides zero ones', () => {
    mount({ alertCounts: { CRITICAL: 1, WARNING: 3, INFO: 0 }, worstSeverity: 'CRITICAL' })
    expect(screen.getByText(/1 CRIT/)).toBeInTheDocument()
    expect(screen.getByText(/3 WARN/)).toBeInTheDocument()
    expect(screen.queryByText(/0 INFO/)).not.toBeInTheDocument()
  })

  it('left border tone matches worstSeverity', () => {
    const { container, rerender } = render(
      <MemoryRouter><CustomerCard customer={{ ...base }} /></MemoryRouter>,
    )
    const cardOf = (root: typeof container) => root.querySelector('[data-test="customer-card"]') as HTMLElement
    expect(cardOf(container).className).toContain('border-severity-ok')

    rerender(<MemoryRouter><CustomerCard customer={{ ...base, worstSeverity: 'WARNING' }} /></MemoryRouter>)
    expect(cardOf(container).className).toContain('border-severity-warn')

    rerender(<MemoryRouter><CustomerCard customer={{ ...base, worstSeverity: 'CRITICAL' }} /></MemoryRouter>)
    expect(cardOf(container).className).toContain('border-severity-crit')
  })

  it('shows em-dash when lastActionAt is undefined', () => {
    mount({ lastActionAt: undefined as any })
    expect(screen.getByText(/last action —/)).toBeInTheDocument()
  })

  it('shows relative time when lastActionAt is set', () => {
    mount()
    expect(screen.getByText(/last action \d+[smhd] ago/)).toBeInTheDocument()
  })

  it('whole card is a link to /customers/:id', () => {
    mount()
    const link = screen.getByRole('link', { name: /acme bank/i })
    expect(link.getAttribute('href')).toBe('/customers/acme')
  })
})
