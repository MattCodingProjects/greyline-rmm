import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'

vi.mock('../hooks/useInstalledAppsAggregate', () => ({
  useInstalledAppsAggregate: vi.fn(),
}))
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({ state: { clients: [{ id: 'c-matt', name: 'JaredPC' }], companies: [], alerts: [] } }),
}))

import { useInstalledAppsAggregate } from '../hooks/useInstalledAppsAggregate'
import { SoftwareAggregateTable } from './SoftwareAggregateTable'

function setupHook(apps: any[]) {
  ;(useInstalledAppsAggregate as any).mockReturnValue({
    apps, loading: false, error: null, refetch: vi.fn(),
  })
}

describe('SoftwareAggregateTable', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders one row per app with name/versions/installed-count/outdated-count', () => {
    setupHook([
      { name: 'Chrome', versions: ['124.0'], devices: [
        { clientId: 'c-matt', version: '124.0', outdated: true, latestVersion: '125.0' },
      ]},
      { name: 'Firefox', versions: ['127.0'], devices: [
        { clientId: 'c-matt', version: '127.0', outdated: false, latestVersion: null },
      ]},
    ])
    render(<SoftwareAggregateTable q="" onlyOutdated={false} />)
    expect(screen.getByText('Chrome')).toBeInTheDocument()
    expect(screen.getByText('Firefox')).toBeInTheDocument()
    expect(screen.getByText('124.0')).toBeInTheDocument()
  })

  it('filters by search query (case-insensitive)', () => {
    setupHook([
      { name: 'Chrome',  versions: ['124.0'], devices: [{ clientId: 'c-matt', version: '124.0', outdated: false, latestVersion: null }] },
      { name: 'Firefox', versions: ['127.0'], devices: [{ clientId: 'c-matt', version: '127.0', outdated: false, latestVersion: null }] },
    ])
    render(<SoftwareAggregateTable q="fire" onlyOutdated={false} />)
    expect(screen.queryByText('Chrome')).not.toBeInTheDocument()
    expect(screen.getByText('Firefox')).toBeInTheDocument()
  })

  it('only-outdated toggle hides apps with no outdated devices', () => {
    setupHook([
      { name: 'Chrome',  versions: ['124.0'], devices: [{ clientId: 'c-matt', version: '124.0', outdated: true,  latestVersion: '125.0' }] },
      { name: 'Firefox', versions: ['127.0'], devices: [{ clientId: 'c-matt', version: '127.0', outdated: false, latestVersion: null }] },
    ])
    render(<SoftwareAggregateTable q="" onlyOutdated={true} />)
    expect(screen.getByText('Chrome')).toBeInTheDocument()
    expect(screen.queryByText('Firefox')).not.toBeInTheDocument()
  })

  it('click row to expand shows per-device list', () => {
    setupHook([
      { name: 'Chrome', versions: ['124.0'], devices: [
        { clientId: 'c-matt', version: '124.0', outdated: true, latestVersion: '125.0' },
      ]},
    ])
    render(<SoftwareAggregateTable q="" onlyOutdated={false} />)
    fireEvent.click(screen.getByRole('button', { name: /chrome/i }))
    expect(screen.getByText(/JaredPC/)).toBeInTheDocument()
    expect(screen.getByText(/125\.0/)).toBeInTheDocument()  // latestVersion shown
  })

  it('renders empty state when zero apps', () => {
    setupHook([])
    render(<SoftwareAggregateTable q="" onlyOutdated={false} />)
    expect(screen.getByText(/no inventory data yet/i)).toBeInTheDocument()
  })

  it('renders no-search-match state when filtered to zero', () => {
    setupHook([
      { name: 'Chrome', versions: ['124.0'], devices: [{ clientId: 'c-matt', version: '124.0', outdated: false, latestVersion: null }] },
    ])
    render(<SoftwareAggregateTable q="banana" onlyOutdated={false} />)
    expect(screen.getByText(/no apps match/i)).toBeInTheDocument()
  })
})
