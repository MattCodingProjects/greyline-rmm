import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'

vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({
    state: {
      clients: [
        { id: 'c-a', name: 'A', status: 'online' },
        { id: 'c-b', name: 'B', status: 'online' },
        { id: 'c-c', name: 'C', status: 'offline' },
      ],
      companies: [], alerts: [],
    },
  }),
}))

import { apiFetch } from '../../api'
import { toast } from 'sonner'
import { SoftwareToolbar } from './SoftwareToolbar'

describe('SoftwareToolbar', () => {
  beforeEach(() => vi.clearAllMocks())

  it('renders search input + only-outdated toggle + Refresh button', () => {
    render(<SoftwareToolbar q="" onChangeQ={vi.fn()} onlyOutdated={false} onToggleOnlyOutdated={vi.fn()} />)
    expect(screen.getByPlaceholderText(/search/i)).toBeInTheDocument()
    expect(screen.getByLabelText(/only outdated/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /refresh inventory/i })).toBeInTheDocument()
  })

  it('typing fires onChangeQ', () => {
    const onChangeQ = vi.fn()
    render(<SoftwareToolbar q="" onChangeQ={onChangeQ} onlyOutdated={false} onToggleOnlyOutdated={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'chrome' } })
    expect(onChangeQ).toHaveBeenCalledWith('chrome')
  })

  it('toggle fires onToggleOnlyOutdated', () => {
    const onToggle = vi.fn()
    render(<SoftwareToolbar q="" onChangeQ={vi.fn()} onlyOutdated={false} onToggleOnlyOutdated={onToggle} />)
    fireEvent.click(screen.getByLabelText(/only outdated/i))
    expect(onToggle).toHaveBeenCalled()
  })

  it('Refresh shows confirm step, Confirm dispatches POST per online device', async () => {
    ;(apiFetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => ({ actionId: 'x' }) } as any)
    render(<SoftwareToolbar q="" onChangeQ={vi.fn()} onlyOutdated={false} onToggleOnlyOutdated={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /refresh inventory/i }))
    expect(screen.getByText(/re-scan inventory on all 2 online devices/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(2))
    const [url1, opts1] = (apiFetch as any).mock.calls[0]
    expect(url1).toBe('/api/actions/')
    expect(opts1.method).toBe('POST')
    expect(JSON.parse(opts1.body)).toMatchObject({ type: 'list_installed_apps' })
    expect(toast.success).toHaveBeenCalled()
  })
})
