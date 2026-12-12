import { render, waitFor } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

// Mock hooks before importing the component
vi.mock('../hooks/useActions', () => ({
  useActions: vi.fn(),
}))
vi.mock('../hooks/useUrlFilters', async () => {
  const real = await vi.importActual<typeof import('../hooks/useUrlFilters')>('../hooks/useUrlFilters')
  return {
    ...real,
    useActionsUrlFilters: vi.fn(),
  }
})
vi.mock('../hooks/useCompanies', () => ({
  useCompanies: () => [{ id: 'acme', name: 'Acme Bank', severity: 'INFO' }],
}))
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({ state: { clients: [{ id: 'c-matt', name: 'Matt MacBook', companyId: 'acme' }], companies: [{ id: 'acme', name: 'Acme Bank' }] } }),
}))
vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))

import { useActions } from '../hooks/useActions'
import { useActionsUrlFilters } from '../hooks/useUrlFilters'
import { apiFetch } from '../../api'
import { toast } from 'sonner'
import { ActionsListView } from './ActionsListView'

const baseAction = (id: string, status: 'success' | 'failed' = 'success') => ({
  id, clientId: 'c-matt', type: 'reboot', payload: {},
  status, dispatchedAt: Date.now(), dispatchedBy: 'orchestrator',
})

function setupHooks(filterOverrides: any = {}, hookOverrides: any = {}) {
  ;(useActionsUrlFilters as any).mockReturnValue({
    filter: { limit: 50, ...filterOverrides },
    setFilter: vi.fn(),
    clearAll: vi.fn(),
  })
  ;(useActions as any).mockReturnValue({
    actions: [baseAction('a1'), baseAction('a2', 'failed')],
    loading: false,
    error: null,
    refetch: vi.fn(),
    ...hookOverrides,
  })
}

describe('ActionsListView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupHooks()
  })

  it('renders toolbar + rows', () => {
    render(<MemoryRouter><ActionsListView /></MemoryRouter>)
    expect(screen.getByPlaceholderText(/search/i)).toBeInTheDocument()
    expect(screen.getAllByText('reboot')).toHaveLength(2)
  })

  it('bulk delete POSTs to /api/actions/batch-delete with selected ids', async () => {
    ;(apiFetch as any).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ deleted: 2 }) })
    const refetch = vi.fn()
    setupHooks({}, { refetch })
    render(<MemoryRouter><ActionsListView /></MemoryRouter>)

    // Select both rows
    const rowCheckboxes = screen.getAllByRole('checkbox')
      .filter(c => (c.getAttribute('aria-label') ?? '').startsWith('Select action'))
    fireEvent.click(rowCheckboxes[0])
    fireEvent.click(rowCheckboxes[1])

    // Click Delete then Confirm
    fireEvent.click(screen.getByRole('button', { name: /delete from log/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))

    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    const [url, options] = (apiFetch as any).mock.calls[0]
    expect(url).toBe('/api/actions/batch-delete')
    expect(options.method).toBe('POST')
    expect(JSON.parse(options.body)).toEqual({ ids: ['a1', 'a2'] })

    await waitFor(() => expect(refetch).toHaveBeenCalled())
    expect(toast.success).toHaveBeenCalled()
  })
})
