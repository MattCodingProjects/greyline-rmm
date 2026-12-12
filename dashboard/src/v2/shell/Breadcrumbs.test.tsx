import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { Breadcrumbs, buildCrumbs } from './Breadcrumbs'

const state = {
  clients: [{ id: 'c-1', name: 'MacBook', companyId: 'co-1' }],
  companies: [{ id: 'co-1', name: 'Acme Corp' }],
} as unknown as Parameters<typeof buildCrumbs>[1]

describe('buildCrumbs', () => {
  it('is just Home on the root', () => {
    expect(buildCrumbs('/', state)).toEqual([{ label: 'Home' }])
  })

  it('resolves a device to Home / Customers / <company> / <device>', () => {
    expect(buildCrumbs('/devices/c-1', state)).toEqual([
      { label: 'Home', to: '/' },
      { label: 'Customers', to: '/customers' },
      { label: 'Acme Corp', to: '/customers/co-1' },
      { label: 'MacBook' }, // current page — no link
    ])
  })

  it('resolves a customer to Home / Customers / <company>', () => {
    expect(buildCrumbs('/customers/co-1', state)).toEqual([
      { label: 'Home', to: '/' },
      { label: 'Customers', to: '/customers' },
      { label: 'Acme Corp' },
    ])
  })

  it('falls back to the raw id when the entity is unknown', () => {
    expect(buildCrumbs('/devices/ghost', state)).toEqual([
      { label: 'Home', to: '/' },
      { label: 'Customers', to: '/customers' },
      { label: 'ghost' },
    ])
  })

  it('labels simple top-level routes', () => {
    expect(buildCrumbs('/software', state)).toEqual([{ label: 'Home', to: '/' }, { label: 'Software' }])
    expect(buildCrumbs('/alerts', state)).toEqual([{ label: 'Home', to: '/' }, { label: 'Alerts' }])
  })
})

vi.mock('../providers/FleetProvider', () => ({ useFleet: () => ({ state }) }))

describe('Breadcrumbs', () => {
  it('renders the trail with links, current page unlinked', () => {
    render(<MemoryRouter initialEntries={['/devices/c-1']}><Breadcrumbs /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'Customers' })).toHaveAttribute('href', '/customers')
    expect(screen.getByRole('link', { name: 'Acme Corp' })).toHaveAttribute('href', '/customers/co-1')
    expect(screen.getByText('MacBook')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'MacBook' })).not.toBeInTheDocument()
  })

  it('renders nothing on the home route', () => {
    const { container } = render(<MemoryRouter initialEntries={['/']}><Breadcrumbs /></MemoryRouter>)
    expect(container.querySelector('nav')).toBeNull()
  })
})
