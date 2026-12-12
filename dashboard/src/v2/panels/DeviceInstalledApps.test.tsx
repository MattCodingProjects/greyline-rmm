import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor, act } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'

const { socketHandlers } = vi.hoisted(() => ({ socketHandlers: {} as Record<string, (d: any) => void> }))
vi.mock('../../socket', () => ({
  default: { on: (e: string, cb: any) => { socketHandlers[e] = cb }, off: () => {} },
}))

vi.mock('../hooks/useDeviceInstalledApps', () => ({
  useDeviceInstalledApps: vi.fn(),
}))
let mockClientStatus: 'online' | 'offline' = 'online'
vi.mock('../providers/FleetProvider', () => ({
  useFleet: () => ({ state: { clients: [{ id: 'c-matt', status: mockClientStatus }] } }),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))

import { useDeviceInstalledApps } from '../hooks/useDeviceInstalledApps'
import { DeviceInstalledApps } from './DeviceInstalledApps'

function setupHook(overrides: any = {}) {
  ;(useDeviceInstalledApps as any).mockReturnValue({
    apps: [],
    collectedAt: null,
    loading: false,
    error: null,
    refetch: vi.fn(),
    ...overrides,
  })
}

describe('DeviceInstalledApps', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockClientStatus = 'online'
    vi.useRealTimers()
    for (const k in socketHandlers) delete socketHandlers[k]
  })

  it('renders apps with outdated rows sorted first, then alpha', () => {
    setupHook({
      apps: [
        { name: 'Zenbook', version: '1.0', outdated: false, latestVersion: null },
        { name: 'Chrome', version: '124.0', outdated: false, latestVersion: null },
        { name: 'Firefox', version: '127.0', outdated: true, latestVersion: '128.0' },
        { name: 'AppA', version: '0.1', outdated: true, latestVersion: null },
      ],
      collectedAt: 1717000000000,
    })

    const { container } = render(<DeviceInstalledApps clientId="c-matt" />)
    const names = Array.from(container.querySelectorAll('tbody tr td:first-child'))
      .map(td => td.textContent?.trim())
    expect(names).toEqual(['AppA', 'Firefox', 'Chrome', 'Zenbook'])
    // Outdated badge shows latestVersion when present
    expect(screen.getByText(/outdated → 128\.0/i)).toBeInTheDocument()
    // Outdated row without latestVersion just shows "outdated"
    const appARow = container.querySelector('tbody tr')!
    expect(appARow.textContent).toMatch(/outdated/i)
    expect(appARow.textContent).not.toMatch(/→/)
  })

  it('search input filters rows (case-insensitive)', () => {
    setupHook({
      apps: [
        { name: 'Chrome', version: '124.0', outdated: false, latestVersion: null },
        { name: 'Firefox', version: '127.0', outdated: false, latestVersion: null },
      ],
      collectedAt: 1,
    })

    const { container } = render(<DeviceInstalledApps clientId="c-matt" />)
    const input = screen.getByPlaceholderText(/search apps/i) as HTMLInputElement

    // Use fireEvent.change to set the controlled input's value
    fireEvent.change(input, { target: { value: 'fire' } })

    const names = Array.from(container.querySelectorAll('tbody tr td:first-child'))
      .map(td => td.textContent?.trim())
    expect(names).toEqual(['Firefox'])
  })

  it('only-outdated checkbox filters out up-to-date rows', () => {
    setupHook({
      apps: [
        { name: 'Chrome', version: '124.0', outdated: false, latestVersion: null },
        { name: 'Firefox', version: '127.0', outdated: true, latestVersion: '128.0' },
      ],
      collectedAt: 1,
    })

    const { container } = render(<DeviceInstalledApps clientId="c-matt" />)
    fireEvent.click(screen.getByLabelText(/only outdated/i))

    const names = Array.from(container.querySelectorAll('tbody tr td:first-child'))
      .map(td => td.textContent?.trim())
    expect(names).toEqual(['Firefox'])
  })

  it('shows "No inventory yet" when collectedAt is null', () => {
    setupHook({ apps: [], collectedAt: null })
    render(<DeviceInstalledApps clientId="c-matt" />)
    expect(screen.getByText(/no inventory yet/i)).toBeInTheDocument()
  })

  it('shows "No apps detected" when collectedAt set but apps empty', () => {
    setupHook({ apps: [], collectedAt: 1717000000000 })
    render(<DeviceInstalledApps clientId="c-matt" />)
    expect(screen.getByText(/no apps detected/i)).toBeInTheDocument()
  })

  it('shows "No matches" when filter excludes everything', () => {
    setupHook({
      apps: [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)
    fireEvent.change(screen.getByPlaceholderText(/search apps/i), { target: { value: 'nope' } })
    expect(screen.getByText(/no matches/i)).toBeInTheDocument()
  })

  it('Re-scan button shows confirm step, then dispatches POST to /api/actions/', async () => {
    const { apiFetch } = await import('../../api')
    ;(apiFetch as any).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ actionId: 'a-1' }) })

    setupHook({
      apps: [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)

    fireEvent.click(screen.getByRole('button', { name: /re-scan now/i }))
    // Confirm pill shown
    expect(screen.getByText(/scan this device/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))

    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/actions/', expect.objectContaining({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'c-matt', type: 'list_installed_apps', payload: {} }),
    })))
  })

  it('Re-scan button shows "Scanning…" busy state after dispatch', async () => {
    const { apiFetch } = await import('../../api')
    ;(apiFetch as any).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ actionId: 'a-1' }) })

    setupHook({
      apps: [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)

    fireEvent.click(screen.getByRole('button', { name: /re-scan now/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))

    await waitFor(() => expect(screen.getByRole('button', { name: /scanning/i })).toBeInTheDocument())
  })

  it('Re-scan button is disabled when client offline', () => {
    mockClientStatus = 'offline'
    setupHook({
      apps: [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)
    const btn = screen.getByRole('button', { name: /re-scan now/i }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })

  it('busy state clears with toast warning after 30s timeout', async () => {
    vi.useFakeTimers()
    const { apiFetch } = await import('../../api')
    ;(apiFetch as any).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ actionId: 'a-1' }) })

    const { toast } = await import('sonner')
    setupHook({
      apps: [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)

    fireEvent.click(screen.getByRole('button', { name: /re-scan now/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))

    // Flush the apiFetch microtask
    await vi.runOnlyPendingTimersAsync()

    // Advance 30s
    await vi.advanceTimersByTimeAsync(30_000)

    expect((toast as any).error).toHaveBeenCalledWith(expect.stringMatching(/timed out/i))
    // Button is no longer in "Scanning…" state
    expect(screen.queryByRole('button', { name: /scanning/i })).toBeNull()
  })

  it('renders error message when hook returns error', () => {
    setupHook({ apps: [], collectedAt: null, error: new Error('HTTP 500') })
    render(<DeviceInstalledApps clientId="c-matt" />)
    expect(screen.getByText(/HTTP 500/)).toBeInTheDocument()
    expect(screen.queryByText(/no inventory yet/i)).not.toBeInTheDocument()
  })

  it('renders a loading skeleton during initial load (loading=true, collectedAt=null)', () => {
    setupHook({ apps: [], collectedAt: null, loading: true })
    render(<DeviceInstalledApps clientId="c-matt" />)
    expect(screen.getByRole('status', { name: /loading inventory/i })).toBeInTheDocument()
    expect(screen.queryByText(/no inventory yet/i)).not.toBeInTheDocument()
  })

  it('clears the 30s timeout on unmount (no stale toast)', async () => {
    vi.useFakeTimers()
    const { apiFetch } = await import('../../api')
    ;(apiFetch as any).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ actionId: 'a-1' }) })

    const { toast } = await import('sonner')
    setupHook({
      apps: [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }],
      collectedAt: 1,
    })
    const { unmount } = render(<DeviceInstalledApps clientId="c-matt" />)

    fireEvent.click(screen.getByRole('button', { name: /re-scan now/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    // Flush only the apiFetch microtask — do NOT advance timers so the 30s timeout is still pending.
    await Promise.resolve()
    await Promise.resolve()

    unmount()
    await vi.advanceTimersByTimeAsync(30_000)

    expect((toast as any).error).not.toHaveBeenCalled()
  })

  it('dispatches update_app for an outdated app', async () => {
    const { apiFetch } = await import('../../api')
    ;(apiFetch as any).mockResolvedValueOnce({ ok: true, status: 200 })

    setupHook({
      apps: [{ name: 'Zoom', version: '5.0', outdated: true, latestVersion: '6.0' }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)

    fireEvent.click(screen.getByRole('button', { name: /^update$/i }))

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith('/api/actions/', expect.objectContaining({ method: 'POST' }))
      const body = JSON.parse((apiFetch as any).mock.calls.at(-1)[1].body)
      expect(body).toEqual({ clientId: 'c-matt', type: 'update_app', payload: { app: 'Zoom' } })
    })
  })

  it('dispatches update_all from the Update all button', async () => {
    const { apiFetch } = await import('../../api')
    ;(apiFetch as any).mockResolvedValueOnce({ ok: true, status: 200 })

    setupHook({
      apps: [{ name: 'Zoom', version: '5.0', outdated: true, latestVersion: '6.0' }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)

    fireEvent.click(screen.getByRole('button', { name: /update all/i }))

    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith('/api/actions/', expect.objectContaining({ method: 'POST' }))
      const body = JSON.parse((apiFetch as any).mock.calls.at(-1)[1].body)
      expect(body).toEqual({ clientId: 'c-matt', type: 'update_all', payload: {} })
    })
  })

  it('does NOT toast on success even if 30s pass after socket-driven busy clear', async () => {
    vi.useFakeTimers()
    const { apiFetch } = await import('../../api')
    ;(apiFetch as any).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ actionId: 'a-1' }) })

    const { toast } = await import('sonner')
    const { act } = await import('@testing-library/react')

    // First render: device has a stale snapshot.
    setupHook({
      apps: [{ name: 'Chrome', version: '124.0', outdated: false, latestVersion: null }],
      collectedAt: 1_000,
    })
    const { rerender } = render(<DeviceInstalledApps clientId="c-matt" />)

    fireEvent.click(screen.getByRole('button', { name: /re-scan now/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    // Flush only the apiFetch promise microtask (not timers) so onRescan's try block completes
    // without advancing the clock and firing the 30s timeout.
    await Promise.resolve()
    await Promise.resolve()

    // Simulate the socket-driven refetch landing with a newer collectedAt — the hook
    // would normally do this on its own, but we drive it via the mock.
    setupHook({
      apps: [{ name: 'Chrome', version: '125.0', outdated: false, latestVersion: null }],
      collectedAt: Date.now() + 1, // newer than lastDispatchedAt
    })
    // Wrap in act so the useEffect that clears busy runs before we advance timers.
    await act(async () => {
      rerender(<DeviceInstalledApps clientId="c-matt" />)
    })

    // Now advance 30s — timeout fires but busy is already false.
    await vi.advanceTimersByTimeAsync(30_000)

    expect((toast as any).error).not.toHaveBeenCalled()
  })

  it('shows a progress indicator and per-row Updating state while an update runs', async () => {
    const { apiFetch } = await import('../../api')
    const { toast } = await import('sonner')
    ;(apiFetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => ({ actionId: 'u1', status: 'sent' }) })
    setupHook({
      apps: [{ name: 'AnyDesk', version: '9.7.0', outdated: true, latestVersion: '9.7.1' }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)

    fireEvent.click(screen.getByRole('button', { name: /^update$/i }))

    expect(await screen.findByRole('progressbar')).toBeInTheDocument()
    expect(screen.getByText(/updating…/i)).toBeInTheDocument()
  })

  it('clears the indicator, pops a success toast, and re-scans when the update completes', async () => {
    const { apiFetch } = await import('../../api')
    const { toast } = await import('sonner')
    ;(apiFetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => ({ actionId: 'u1', status: 'sent' }) })
    setupHook({
      apps: [{ name: 'AnyDesk', version: '9.7.0', outdated: true, latestVersion: '9.7.1' }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)

    fireEvent.click(screen.getByRole('button', { name: /^update$/i }))
    await screen.findByRole('progressbar')
    ;(apiFetch as any).mockClear()

    await act(async () => {
      socketHandlers['action_result']({ clientId: 'c-matt', actionId: 'u1', status: 'success', type: 'update_app' })
    })

    await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument())
    expect((toast as any).success).toHaveBeenCalledWith(expect.stringMatching(/anydesk updated/i))
    // last update done → auto re-scan to refresh versions
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/actions/', expect.objectContaining({
      method: 'POST',
      body: expect.stringContaining('"type":"list_installed_apps"'),
    })))
  })

  it('pops an error toast when an update reports failure', async () => {
    const { apiFetch } = await import('../../api')
    const { toast } = await import('sonner')
    ;(apiFetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => ({ actionId: 'u1', status: 'sent' }) })
    setupHook({
      apps: [{ name: 'AnyDesk', version: '9.7.0', outdated: true, latestVersion: '9.7.1' }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)

    fireEvent.click(screen.getByRole('button', { name: /^update$/i }))
    await screen.findByRole('progressbar')

    await act(async () => {
      socketHandlers['action_result']({ clientId: 'c-matt', actionId: 'u1', status: 'failed', stderr: 'winget exit 1', type: 'update_app' })
    })

    await waitFor(() => expect((toast as any).error).toHaveBeenCalled())
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  })

  it('ignores action_result for a different client or unknown actionId', async () => {
    const { apiFetch } = await import('../../api')
    const { toast } = await import('sonner')
    ;(apiFetch as any).mockResolvedValue({ ok: true, status: 200, json: async () => ({ actionId: 'u1', status: 'sent' }) })
    setupHook({
      apps: [{ name: 'AnyDesk', version: '9.7.0', outdated: true, latestVersion: '9.7.1' }],
      collectedAt: 1,
    })
    render(<DeviceInstalledApps clientId="c-matt" />)
    fireEvent.click(screen.getByRole('button', { name: /^update$/i }))
    await screen.findByRole('progressbar')

    await act(async () => {
      socketHandlers['action_result']({ clientId: 'other', actionId: 'u1', status: 'success' })
      socketHandlers['action_result']({ clientId: 'c-matt', actionId: 'nope', status: 'success' })
    })

    // Still running — neither event matched this device's tracked update, so no
    // completion toast fired (the dispatch "Updating…" toast is expected).
    expect(screen.getByRole('progressbar')).toBeInTheDocument()
    expect((toast as any).success).not.toHaveBeenCalledWith(expect.stringMatching(/updated|finished/i))
  })
})
