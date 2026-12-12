import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { DeviceDangerControl } from './DeviceDangerControl'
import { apiFetch } from '../../api'

const navigate = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }))
vi.mock('../../api', () => ({ apiFetch: vi.fn() }))
const mockApi = vi.mocked(apiFetch)

const ok = () => ({ ok: true, json: async () => ({ success: true }) }) as Response

beforeEach(() => {
  mockApi.mockReset()
  mockApi.mockResolvedValue(ok())
  navigate.mockReset()
})

const offline = { id: 'c-1', name: 'Box', status: 'offline' }

describe('DeviceDangerControl', () => {
  it('does not delete on render or on first (reveal) click — two-step', () => {
    render(<DeviceDangerControl client={offline} />)
    expect(mockApi).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /remove…/i }))
    expect(mockApi).not.toHaveBeenCalled()
  })

  it('DELETEs the client and navigates home on confirm', async () => {
    render(<DeviceDangerControl client={offline} />)
    fireEvent.click(screen.getByRole('button', { name: /remove…/i }))
    fireEvent.click(screen.getByRole('button', { name: /yes, remove/i }))
    await waitFor(() => expect(mockApi).toHaveBeenCalledTimes(1))
    expect(mockApi.mock.calls[0][0]).toBe('/api/clients/c-1')
    expect((mockApi.mock.calls[0][1] as RequestInit).method).toBe('DELETE')
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/'))
  })

  it('cancel hides the confirm without deleting', () => {
    render(<DeviceDangerControl client={offline} />)
    fireEvent.click(screen.getByRole('button', { name: /remove…/i }))
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }))
    expect(mockApi).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /yes, remove/i })).not.toBeInTheDocument()
  })

  it('warns when the device is online', () => {
    render(<DeviceDangerControl client={{ id: 'c-1', name: 'Box', status: 'online' }} />)
    fireEvent.click(screen.getByRole('button', { name: /remove…/i }))
    expect(screen.getByText(/re-register/i)).toBeInTheDocument()
  })

  it('surfaces an inline error and does not navigate on failure', async () => {
    mockApi.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response)
    render(<DeviceDangerControl client={offline} />)
    fireEvent.click(screen.getByRole('button', { name: /remove…/i }))
    fireEvent.click(screen.getByRole('button', { name: /yes, remove/i }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/boom/i))
    expect(navigate).not.toHaveBeenCalled()
  })

  it('disables the confirm button while the DELETE is in flight', async () => {
    mockApi.mockReturnValue(new Promise(() => {}))
    render(<DeviceDangerControl client={offline} />)
    fireEvent.click(screen.getByRole('button', { name: /remove…/i }))
    fireEvent.click(screen.getByRole('button', { name: /yes, remove/i }))
    await waitFor(() => expect(screen.getByRole('button', { name: /removing…/i })).toBeDisabled())
  })
})
