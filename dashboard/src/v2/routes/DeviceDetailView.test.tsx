import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { screen } from '@testing-library/dom'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

vi.mock('../hooks/useDeviceMetricsHistory', () => ({
  useDeviceMetricsHistory: vi.fn(),
}))
vi.mock('../hooks/useDeviceProcesses', () => ({
  useDeviceProcesses: vi.fn(),
}))
vi.mock('../hooks/useActions', () => ({
  useActions: vi.fn(),
}))
vi.mock('../providers/FleetProvider', () => ({
  useFleet: vi.fn(),
}))
vi.mock('../providers/AuthProvider', () => ({
  useAuth: vi.fn(),
}))

import { useDeviceMetricsHistory } from '../hooks/useDeviceMetricsHistory'
import { useDeviceProcesses } from '../hooks/useDeviceProcesses'
import { useActions } from '../hooks/useActions'
import { useFleet } from '../providers/FleetProvider'
import { useAuth } from '../providers/AuthProvider'
import { DeviceDetailView } from './DeviceDetailView'

const fleetWithMatt = {
  state: {
    companies: [{ id: 'acme', name: 'Acme Bank' }],
    clients: [{ id: 'c-matt', companyId: 'acme', name: 'JaredPC', status: 'online', os: 'macOS Sonoma' }],
    alerts: [],
  },
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/devices/:id" element={<DeviceDetailView />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('DeviceDetailView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(useDeviceMetricsHistory as any).mockReturnValue({
      points: [
        { timestamp: 1, cpu: 23, ram: 64, disk: 87 },
        { timestamp: 2, cpu: 25, ram: 65, disk: 87 },
      ],
      loading: false, error: null, refetch: vi.fn(),
    })
    ;(useDeviceProcesses as any).mockReturnValue({
      processes: null, loading: false, error: null, refetch: vi.fn(), kill: vi.fn(),
    })
    ;(useActions as any).mockReturnValue({ actions: [], loading: false, error: null, refetch: vi.fn() })
    ;(useFleet as any).mockReturnValue(fleetWithMatt)
    ;(useAuth as any).mockReturnValue({
      user: { email: 'x@greyline', role: 'operator' }, authChecked: true,
      signIn: vi.fn(), signOut: vi.fn(), refreshUser: vi.fn(),
    })
  })

  it('renders header, three metric cards, processes, alerts, actions', () => {
    renderAt('/devices/c-matt')
    expect(screen.getByText('JaredPC')).toBeInTheDocument()
    expect(screen.getByText('CPU')).toBeInTheDocument()
    expect(screen.getByText('RAM')).toBeInTheDocument()
    expect(screen.getByText('DISK')).toBeInTheDocument()
    expect(screen.getByText(/running processes/i)).toBeInTheDocument()
    expect(screen.getByText(/device alerts/i)).toBeInTheDocument()
    expect(screen.getByText(/recent actions/i)).toBeInTheDocument()
  })

  it('passes latest metric values to MetricCards (rounded)', () => {
    renderAt('/devices/c-matt')
    expect(screen.getByText('25%')).toBeInTheDocument()
    expect(screen.getByText('65%')).toBeInTheDocument()
    expect(screen.getByText('87%')).toBeInTheDocument()
  })

  it('shows "Device not found" when clientId not in fleet state', () => {
    ;(useFleet as any).mockReturnValue({ state: { companies: [], clients: [], alerts: [] } })
    renderAt('/devices/c-nope')
    expect(screen.getByText(/device not found/i)).toBeInTheDocument()
  })
})
