import { it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { DeviceSecurityControl } from './DeviceSecurityControl'

vi.mock('../../api', () => ({ apiFetch: vi.fn() }))
import { apiFetch } from '../../api'
const mockFetch = apiFetch as unknown as ReturnType<typeof vi.fn>

const ok = (body: object = {}) => ({ ok: true, status: 200, json: async () => body })

beforeEach(() => { mockFetch.mockReset() })

it('shows the un-enforced state with an enable control', () => {
  render(<DeviceSecurityControl client={{ id: 'c-1', operatorEnforce: false }} />)
  expect(screen.getByText(/not enforced/i)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /require signed actions/i })).toBeInTheDocument()
})

it('shows the enforced state with a disable control', () => {
  render(<DeviceSecurityControl client={{ id: 'c-1', operatorEnforce: true }} />)
  expect(screen.getByText(/^enforced$/i)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /disable enforcement/i })).toBeInTheDocument()
})

it('enabling requires a confirm step, then PATCHes operatorEnforce:true', async () => {
  mockFetch.mockResolvedValue(ok({ id: 'c-1', operatorEnforce: true }))
  render(<DeviceSecurityControl client={{ id: 'c-1', operatorEnforce: false }} />)

  fireEvent.click(screen.getByRole('button', { name: /require signed actions/i }))
  // Not dispatched yet — confirm first
  expect(mockFetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))

  await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/api/clients/c-1', expect.objectContaining({
    method: 'PATCH',
    body: JSON.stringify({ operatorEnforce: true }),
  })))
})

it('disabling PATCHes operatorEnforce:false without a confirm step', async () => {
  mockFetch.mockResolvedValue(ok({ id: 'c-1', operatorEnforce: false }))
  render(<DeviceSecurityControl client={{ id: 'c-1', operatorEnforce: true }} />)

  fireEvent.click(screen.getByRole('button', { name: /disable enforcement/i }))
  await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/api/clients/c-1', expect.objectContaining({
    method: 'PATCH',
    body: JSON.stringify({ operatorEnforce: false }),
  })))
})

it('surfaces the server guard error when no keys are enrolled', async () => {
  mockFetch.mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'cannot enable operatorEnforce: no operator signing keys enrolled' }) })
  render(<DeviceSecurityControl client={{ id: 'c-1', operatorEnforce: false }} />)

  fireEvent.click(screen.getByRole('button', { name: /require signed actions/i }))
  fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
  expect(await screen.findByRole('alert')).toHaveTextContent(/no operator signing keys/i)
})
