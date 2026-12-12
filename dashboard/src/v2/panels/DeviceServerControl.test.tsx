import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { DeviceServerControl } from './DeviceServerControl'
import { apiFetch } from '../../api'

vi.mock('../../api', () => ({ apiFetch: vi.fn() }))
const mockApi = vi.mocked(apiFetch)

const ok = () => ({ ok: true, json: async () => ({}) }) as Response

beforeEach(() => { mockApi.mockReset(); mockApi.mockResolvedValue(ok()) })

function bodyOf(callIndex: number) {
  return JSON.parse((mockApi.mock.calls[callIndex][1] as RequestInit).body as string)
}

describe('DeviceServerControl', () => {
  it('reflects serverProfile.isServer in the toggle (on)', () => {
    render(<DeviceServerControl client={{ id: 'c-1', serverProfile: { isServer: true, watchedServices: [], eventLogScan: true, rebootCheck: true } }} />)
    expect(screen.getByRole('checkbox')).toBeChecked()
  })

  it('toggle is off when serverProfile is absent', () => {
    render(<DeviceServerControl client={{ id: 'c-1' }} />)
    expect(screen.getByRole('checkbox')).not.toBeChecked()
  })

  it('toggling on PATCHes the full default profile with isServer:true', async () => {
    render(<DeviceServerControl client={{ id: 'c-1' }} />)
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() => expect(mockApi).toHaveBeenCalledTimes(1))
    expect(mockApi.mock.calls[0][0]).toBe('/api/clients/c-1')
    expect((mockApi.mock.calls[0][1] as RequestInit).method).toBe('PATCH')
    expect(bodyOf(0)).toEqual({
      serverProfile: { isServer: true, watchedServices: [], eventLogScan: true, rebootCheck: true },
    })
  })

  it('renders existing chips and Add appends, PATCHing the full profile', async () => {
    render(<DeviceServerControl client={{ id: 'c-1', serverProfile: { isServer: true, watchedServices: ['nginx'], eventLogScan: true, rebootCheck: true } }} />)
    expect(screen.getByText('nginx')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText(/service name/i), { target: { value: 'postgres' } })
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
    await waitFor(() => expect(mockApi).toHaveBeenCalledTimes(1))
    expect(bodyOf(0)).toEqual({
      serverProfile: { isServer: true, watchedServices: ['nginx', 'postgres'], eventLogScan: true, rebootCheck: true },
    })
  })

  it('removing a chip PATCHes the profile without it', async () => {
    render(<DeviceServerControl client={{ id: 'c-1', serverProfile: { isServer: true, watchedServices: ['nginx', 'postgres'], eventLogScan: true, rebootCheck: true } }} />)
    fireEvent.click(screen.getByRole('button', { name: /stop watching nginx/i }))
    await waitFor(() => expect(mockApi).toHaveBeenCalledTimes(1))
    expect(bodyOf(0)).toEqual({
      serverProfile: { isServer: true, watchedServices: ['postgres'], eventLogScan: true, rebootCheck: true },
    })
  })

  it('toggling off keeps watchedServices', async () => {
    render(<DeviceServerControl client={{ id: 'c-1', serverProfile: { isServer: true, watchedServices: ['nginx'], eventLogScan: true, rebootCheck: true } }} />)
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() => expect(mockApi).toHaveBeenCalledTimes(1))
    expect(bodyOf(0)).toEqual({
      serverProfile: { isServer: false, watchedServices: ['nginx'], eventLogScan: true, rebootCheck: true },
    })
  })

  it('ignores empty/whitespace and duplicate service names (no PATCH)', async () => {
    render(<DeviceServerControl client={{ id: 'c-1', serverProfile: { isServer: true, watchedServices: ['nginx'], eventLogScan: true, rebootCheck: true } }} />)
    const input = screen.getByPlaceholderText(/service name/i)
    const add = screen.getByRole('button', { name: /^add$/i })

    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.click(add)
    fireEvent.change(input, { target: { value: 'nginx' } })
    fireEvent.click(add)

    await new Promise(r => setTimeout(r, 0))
    expect(mockApi).not.toHaveBeenCalled()
  })

  it('surfaces an inline error when the PATCH fails', async () => {
    mockApi.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response)
    render(<DeviceServerControl client={{ id: 'c-1' }} />)
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/boom|could not save/i))
  })

  it('duplicate guard is case-insensitive — Spooler/spooler does NOT PATCH', async () => {
    render(<DeviceServerControl client={{ id: 'c-1', serverProfile: { isServer: true, watchedServices: ['Spooler'], eventLogScan: true, rebootCheck: true } }} />)
    const input = screen.getByPlaceholderText(/service name/i)
    const add = screen.getByRole('button', { name: /^add$/i })

    fireEvent.change(input, { target: { value: 'spooler' } })
    fireEvent.click(add)

    await new Promise(r => setTimeout(r, 0))
    expect(mockApi).not.toHaveBeenCalled()
  })

  it('controls are disabled while a PATCH is in flight (busy state)', async () => {
    mockApi.mockReturnValue(new Promise(() => {}))
    render(<DeviceServerControl client={{ id: 'c-1', serverProfile: { isServer: true, watchedServices: [], eventLogScan: true, rebootCheck: true } }} />)
    fireEvent.click(screen.getByRole('checkbox'))
    // The toggle and Add input should immediately become disabled while the promise is pending
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeDisabled())
    expect(screen.getByPlaceholderText(/service name/i)).toBeDisabled()
    expect(screen.getByRole('button', { name: /^add$/i })).toBeDisabled()
  })

  it('error clears after a failed PATCH is followed by a successful one', async () => {
    mockApi.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response)
    mockApi.mockResolvedValue(ok())
    render(<DeviceServerControl client={{ id: 'c-1' }} />)

    // First toggle — fails
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())

    // Second toggle — succeeds
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })
})
