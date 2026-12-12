import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { ActionDrawer } from './ActionDrawer'
import type { Client } from '../providers/fleetReducer'

const dispatchMock = vi.fn()
vi.mock('../hooks/useDispatchAction', () => ({
  useDispatchAction: () => ({ dispatch: dispatchMock, running: false }),
}))
vi.mock('../hooks/useRegisteredApps', () => ({
  useRegisteredApps: () => ({ apps: [{ key: 'chrome', name: 'Google Chrome' }], loading: false }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const client: Client = { id: 'c-1', name: 'MacBook', os: 'darwin', companyId: 'co-1', status: 'online' } as Client

beforeEach(() => { dispatchMock.mockReset() })

function open() {
  render(<ActionDrawer client={client} open onOpenChange={() => {}} />)
}

describe('ActionDrawer', () => {
  it('lists actions grouped by category', () => {
    open()
    expect(screen.getByText('Diagnostics')).toBeInTheDocument()
    expect(screen.getByText('Disk usage')).toBeInTheDocument()
    expect(screen.getByText('Reset printing system')).toBeInTheDocument()
  })

  it('runs a no-input action and shows the result', async () => {
    dispatchMock.mockResolvedValue([{ clientId: 'c-1', ok: true, result: { status: 'success', exitCode: 0, stdout: '/ 50% used', stderr: '' } }])
    open()
    fireEvent.click(screen.getByText('Disk usage'))
    fireEvent.click(screen.getByRole('button', { name: /^run$/i }))
    await waitFor(() => expect(dispatchMock).toHaveBeenCalled())
    const args = dispatchMock.mock.calls[0][0]
    expect(args).toMatchObject({ clientIds: ['c-1'], type: 'disk_usage', wait: true })
    expect(await screen.findByText(/50% used/)).toBeInTheDocument()
  })

  it('blocks running a required-input action until valid', () => {
    open()
    fireEvent.click(screen.getByText('Restart service'))
    const run = screen.getByRole('button', { name: /^run$/i })
    expect(run).toBeDisabled()
    fireEvent.change(screen.getByLabelText(/service name/i), { target: { value: 'cups' } })
    expect(run).not.toBeDisabled()
  })

  it('requires confirm for destructive actions before dispatching', async () => {
    dispatchMock.mockResolvedValue([{ clientId: 'c-1', ok: true, result: { status: 'success', exitCode: 0 } }])
    open()
    fireEvent.click(screen.getByText('Empty trash'))
    fireEvent.click(screen.getByRole('button', { name: /^run$/i }))
    expect(dispatchMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }))
    await waitFor(() => expect(dispatchMock).toHaveBeenCalled())
  })

  it('app-key actions render a picker from registered apps', () => {
    open()
    fireEvent.click(screen.getByText('Clear app cache'))
    expect(screen.getByRole('option', { name: 'Google Chrome' })).toBeInTheDocument()
  })

  it('gates Run on an app-key action until an app is selected', () => {
    open()
    fireEvent.click(screen.getByText('Clear app cache'))
    const run = screen.getByRole('button', { name: /^run$/i })
    expect(run).toBeDisabled()                                  // nothing selected yet
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'chrome' } })
    expect(run).not.toBeDisabled()
  })

  it('does not dispatch when the device went offline after the drawer opened', () => {
    const offline = { ...client, status: 'offline' } as Client
    render(<ActionDrawer client={offline} open onOpenChange={() => {}} />)
    fireEvent.click(screen.getByText('Disk usage'))
    fireEvent.click(screen.getByRole('button', { name: /^run$/i }))
    expect(dispatchMock).not.toHaveBeenCalled()
  })

  it('shows a dispatched message (not an exit code) for fire-and-forget reboot', async () => {
    dispatchMock.mockResolvedValue([{ clientId: 'c-1', ok: true, result: { actionId: 'a1', status: 'sent' } }])
    open()
    fireEvent.click(screen.getByText('Reboot'))
    fireEvent.click(screen.getByRole('button', { name: /^run$/i }))   // destructive → confirm step
    fireEvent.click(screen.getByRole('button', { name: /confirm/i })) // → dispatch (fire mode)
    expect(await screen.findByText(/dispatched/i)).toBeInTheDocument()
    expect(screen.queryByText(/exit 0/i)).not.toBeInTheDocument()
  })
})
