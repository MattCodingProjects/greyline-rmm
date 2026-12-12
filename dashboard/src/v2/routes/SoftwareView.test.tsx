import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'

vi.mock('../hooks/useInstalledAppsAggregate', () => ({
  useInstalledAppsAggregate: vi.fn(),
}))
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({
    state: {
      clients: [{ id: 'c-matt', name: 'JaredPC', status: 'online' }],
      companies: [], alerts: [],
    },
  }),
}))
vi.mock('../../api', () => ({ apiFetch: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { useInstalledAppsAggregate } from '../hooks/useInstalledAppsAggregate'
import { SoftwareView } from './SoftwareView'

function setupHook(apps: any[]) {
  ;(useInstalledAppsAggregate as any).mockReturnValue({
    apps, loading: false, error: null, refetch: vi.fn(),
  })
}

const SAMPLE = [
  { name: 'Chrome',  versions: ['124.0'], devices: [{ clientId: 'c-matt', version: '124.0', outdated: true,  latestVersion: '125.0' }] },
  { name: 'Firefox', versions: ['127.0'], devices: [{ clientId: 'c-matt', version: '127.0', outdated: false, latestVersion: null }] },
]

describe('SoftwareView (integration)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders the toolbar and the aggregate table populated from the hook', () => {
    setupHook(SAMPLE)
    render(<SoftwareView />)
    // Toolbar
    expect(screen.getByPlaceholderText(/search apps/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /refresh inventory/i })).toBeInTheDocument()
    // Table rows from the hook — would catch a data/apps destructure regression
    expect(screen.getByText('Chrome')).toBeInTheDocument()
    expect(screen.getByText('Firefox')).toBeInTheDocument()
  })

  it('typing in the toolbar search filters the table (cross-component wiring)', () => {
    setupHook(SAMPLE)
    render(<SoftwareView />)
    fireEvent.change(screen.getByPlaceholderText(/search apps/i), { target: { value: 'fire' } })
    expect(screen.queryByText('Chrome')).not.toBeInTheDocument()
    expect(screen.getByText('Firefox')).toBeInTheDocument()
  })

  it('toggling only-outdated hides up-to-date apps end-to-end', () => {
    setupHook(SAMPLE)
    render(<SoftwareView />)
    fireEvent.click(screen.getByLabelText(/only outdated/i))
    expect(screen.getByText('Chrome')).toBeInTheDocument()
    expect(screen.queryByText('Firefox')).not.toBeInTheDocument()
  })

  it('shows the empty state when the hook returns no inventory', () => {
    setupHook([])
    render(<SoftwareView />)
    expect(screen.getByText(/no inventory data yet/i)).toBeInTheDocument()
  })
})
