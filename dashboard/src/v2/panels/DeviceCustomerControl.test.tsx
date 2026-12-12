import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { DeviceCustomerControl } from './DeviceCustomerControl'
import { apiFetch } from '../../api'

vi.mock('../../api', () => ({ apiFetch: vi.fn() }))
const mockApi = vi.mocked(apiFetch)

const companies = [
  { id: 'co-1', name: 'Acme Bank' },
  { id: 'co-2', name: 'Beta Corp', psrTenantId: 't-beta' },
]

beforeEach(() => { mockApi.mockReset() })

describe('DeviceCustomerControl', () => {
  it('shows the current customer name', () => {
    render(<DeviceCustomerControl client={{ id: 'c-1', companyId: 'co-1' }} companies={companies} />)
    expect(screen.getByText('Acme Bank')).toBeInTheDocument()
  })

  it('shows "Unassigned" when the device has no company', () => {
    render(<DeviceCustomerControl client={{ id: 'c-1' }} companies={companies} />)
    expect(screen.getByText(/unassigned/i)).toBeInTheDocument()
  })

  it('PATCHes the device when picking an existing customer', async () => {
    mockApi.mockResolvedValue({ ok: true, json: async () => ({}) } as Response)
    render(<DeviceCustomerControl client={{ id: 'c-1', companyId: 'co-1' }} companies={companies} />)
    fireEvent.click(screen.getByRole('button', { name: /change customer/i }))
    fireEvent.click(screen.getByText('Beta Corp'))
    await waitFor(() => expect(mockApi).toHaveBeenCalledWith(
      '/api/clients/c-1',
      expect.objectContaining({ method: 'PATCH' }),
    ))
    const body = JSON.parse((mockApi.mock.calls[0][1] as RequestInit).body as string)
    expect(body).toEqual({ companyId: 'co-2' })
  })

  it('creates a new customer then assigns it', async () => {
    mockApi
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'co-new', name: 'New Co' }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) } as Response)
    render(<DeviceCustomerControl client={{ id: 'c-1' }} companies={companies} />)
    fireEvent.click(screen.getByRole('button', { name: /change customer/i }))
    fireEvent.click(screen.getByText(/new customer/i))
    fireEvent.change(screen.getByPlaceholderText(/customer name/i), { target: { value: 'New Co' } })
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }))
    await waitFor(() => expect(mockApi).toHaveBeenCalledTimes(2))
    expect(mockApi.mock.calls[0][0]).toBe('/api/companies')
    expect(mockApi.mock.calls[1][0]).toBe('/api/clients/c-1')
    expect(JSON.parse((mockApi.mock.calls[1][1] as RequestInit).body as string)).toEqual({ companyId: 'co-new' })
  })

  it('shows the PSR caution when moving a device whose current company has a psrTenantId', () => {
    render(<DeviceCustomerControl client={{ id: 'c-1', companyId: 'co-2' }} companies={companies} />)
    fireEvent.click(screen.getByRole('button', { name: /change customer/i }))
    expect(screen.getByText(/WhatsApp-bot identity/i)).toBeInTheDocument()
  })

  it('surfaces an inline error when the PATCH fails', async () => {
    mockApi.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response)
    render(<DeviceCustomerControl client={{ id: 'c-1', companyId: 'co-1' }} companies={companies} />)
    fireEvent.click(screen.getByRole('button', { name: /change customer/i }))
    fireEvent.click(screen.getByText('Beta Corp'))
    await waitFor(() => expect(screen.getByText(/boom|failed/i)).toBeInTheDocument())
  })
})
