import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'

vi.mock('../hooks/useDeviceProcesses', () => ({
  useDeviceProcesses: vi.fn(),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { useDeviceProcesses } from '../hooks/useDeviceProcesses'
import { toast } from 'sonner'
import { DeviceProcesses } from './DeviceProcesses'

const onlineClient = { id: 'c-matt', status: 'online' as const } as any
const offlineClient = { id: 'c-matt', status: 'offline' as const } as any

function setupHook(overrides: any = {}) {
  ;(useDeviceProcesses as any).mockReturnValue({
    processes: null,
    loading: false,
    error: null,
    refetch: vi.fn(),
    kill: vi.fn(),
    ...overrides,
  })
}

describe('DeviceProcesses', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders "Press Refresh to load" when processes is null and device is online', () => {
    setupHook()
    render(<DeviceProcesses clientId="c-matt" client={onlineClient} />)
    expect(screen.getByText(/press refresh to load/i)).toBeInTheDocument()
  })

  it('renders "Device offline" when client is offline', () => {
    setupHook()
    render(<DeviceProcesses clientId="c-matt" client={offlineClient} />)
    expect(screen.getByText(/device offline/i)).toBeInTheDocument()
  })

  it('Refresh button is disabled when offline', () => {
    setupHook()
    render(<DeviceProcesses clientId="c-matt" client={offlineClient} />)
    const btn = screen.getByRole('button', { name: /refresh/i }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })

  it('clicking Refresh calls hook refetch', () => {
    const refetch = vi.fn()
    setupHook({ refetch })
    render(<DeviceProcesses clientId="c-matt" client={onlineClient} />)
    fireEvent.click(screen.getByRole('button', { name: /refresh/i }))
    expect(refetch).toHaveBeenCalled()
  })

  it('renders process rows when processes is non-empty', () => {
    setupHook({ processes: [
      { pid: 324, name: 'logd' },
      { pid: 5969, name: 'GreylineAgent' },
    ] })
    render(<DeviceProcesses clientId="c-matt" client={onlineClient} />)
    expect(screen.getByText('324')).toBeInTheDocument()
    expect(screen.getByText('logd')).toBeInTheDocument()
    expect(screen.getByText('5969')).toBeInTheDocument()
    expect(screen.getByText('GreylineAgent')).toBeInTheDocument()
  })

  it('Kill button opens inline confirm; Confirm calls hook kill', async () => {
    const kill = vi.fn().mockResolvedValue(undefined)
    setupHook({ processes: [{ pid: 5969, name: 'GreylineAgent' }], kill })
    render(<DeviceProcesses clientId="c-matt" client={onlineClient} />)
    fireEvent.click(screen.getByRole('button', { name: /^kill$/i }))
    expect(screen.getByText(/kill GreylineAgent/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    await waitFor(() => expect(kill).toHaveBeenCalledWith(5969, 'GreylineAgent'))
    expect(toast.success).toHaveBeenCalled()
  })

  it('Kill error surfaces via toast', async () => {
    const kill = vi.fn().mockRejectedValue(new Error('denied'))
    setupHook({ processes: [{ pid: 5969, name: 'GreylineAgent' }], kill })
    render(<DeviceProcesses clientId="c-matt" client={onlineClient} />)
    fireEvent.click(screen.getByRole('button', { name: /^kill$/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
  })

  it('renders "No processes returned" when processes is empty array', () => {
    setupHook({ processes: [] })
    render(<DeviceProcesses clientId="c-matt" client={onlineClient} />)
    expect(screen.getByText(/no processes returned/i)).toBeInTheDocument()
  })
})
