import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DeviceBackupControl } from './DeviceBackupControl'
import { apiFetch } from '../../api'
import * as api from '../../api'

vi.mock('../../api', () => ({ apiFetch: vi.fn() }))
const mockApi = vi.mocked(apiFetch)

const ok = () => ({ ok: true, json: async () => ({}) }) as Response

beforeEach(() => { mockApi.mockReset(); mockApi.mockResolvedValue(ok()) })

function bodyOf(callIndex: number) {
  return JSON.parse((mockApi.mock.calls[callIndex][1] as RequestInit).body as string)
}

const ENABLED_PROFILE = {
  enabled: true,
  level: 'data' as const,
  paths: ['C:/Users', 'D:/data'],
  schedule: 'daily',
  retention: { daily: 30, weekly: 12, monthly: 12 },
  repoId: 'cl-1',
}

describe('DeviceBackupControl', () => {
  it('shows backup as off when backupProfile is absent', () => {
    render(<DeviceBackupControl client={{ id: 'cl-1' }} />)
    expect(screen.getByRole('checkbox')).not.toBeChecked()
  })

  it('shows backup as on when backupProfile.enabled is true', () => {
    render(<DeviceBackupControl client={{ id: 'cl-1', backupProfile: ENABLED_PROFILE }} />)
    expect(screen.getByRole('checkbox')).toBeChecked()
  })

  it('enabling backup + editing paths + Save PATCHes with backupProfile enabled:true and edited paths', async () => {
    const user = userEvent.setup()
    render(<DeviceBackupControl client={{ id: 'cl-1' }} />)

    // Enable backup
    await user.click(screen.getByRole('checkbox'))

    // Edit paths — clear the textarea and type new paths
    const textarea = screen.getByRole('textbox', { name: /backup paths/i })
    await user.clear(textarea)
    await user.type(textarea, 'C:/Users\nD:/data')

    // Save
    await user.click(screen.getByRole('button', { name: /save/i }))

    await waitFor(() => expect(mockApi).toHaveBeenCalledTimes(1))
    expect(mockApi.mock.calls[0][0]).toBe('/api/clients/cl-1')
    expect((mockApi.mock.calls[0][1] as RequestInit).method).toBe('PATCH')
    const body = bodyOf(0)
    expect(body.backupProfile.enabled).toBe(true)
    expect(body.backupProfile.paths).toEqual(['C:/Users', 'D:/data'])
  })

  it('shows a failure indicator when backupState.lastStatus is "failed"', () => {
    render(
      <DeviceBackupControl
        client={{
          id: 'cl-1',
          backupProfile: ENABLED_PROFILE,
          backupState: {
            lastStatus: 'failed',
            lastBackupAt: null,
            lastResultAt: Date.now(),
            lastError: 'restic: no space left on device',
          },
        }}
      />
    )
    expect(screen.getByText(/failed/i)).toBeInTheDocument()
    expect(screen.getByText(/restic: no space left on device/i)).toBeInTheDocument()
  })

  it('shows a success/last-backup indicator when lastStatus is "ok" and lastBackupAt is set', () => {
    const lastBackupAt = Date.now() - 60_000 // 1 minute ago
    render(
      <DeviceBackupControl
        client={{
          id: 'cl-1',
          backupProfile: ENABLED_PROFILE,
          backupState: {
            lastStatus: 'ok',
            lastBackupAt,
            lastResultAt: lastBackupAt,
            lastError: null,
          },
        }}
      />
    )
    // Should show last backup time indicator (not a failure)
    expect(screen.queryByText(/restic/i)).not.toBeInTheDocument()
    // Should show success/ok indicator
    expect(screen.getByText(/last backup/i)).toBeInTheDocument()
  })

  it('surfaces an inline error when the PATCH fails', async () => {
    mockApi.mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response)
    const user = userEvent.setup()
    render(<DeviceBackupControl client={{ id: 'cl-1', backupProfile: ENABLED_PROFILE }} />)

    await user.click(screen.getByRole('button', { name: /save/i }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/boom|could not save/i))
  })

  it('can disable backup and save (Save reachable when disabled)', async () => {
    const user = userEvent.setup()
    render(<DeviceBackupControl client={{ id: 'cl-1', backupProfile: ENABLED_PROFILE }} />)

    // Checkbox is checked — uncheck to disable
    const checkbox = screen.getByRole('checkbox')
    expect(checkbox).toBeChecked()
    await user.click(checkbox)
    expect(checkbox).not.toBeChecked()

    // Save button must still be present after disabling
    const saveBtn = screen.getByRole('button', { name: /save/i })
    expect(saveBtn).toBeInTheDocument()

    await user.click(saveBtn)

    await waitFor(() => expect(mockApi).toHaveBeenCalledTimes(1))
    expect(mockApi.mock.calls[0][0]).toBe('/api/clients/cl-1')
    expect((mockApi.mock.calls[0][1] as RequestInit).method).toBe('PATCH')
    const body = bodyOf(0)
    expect(body.backupProfile.enabled).toBe(false)
  })

  it('controls are disabled while a PATCH is in flight', async () => {
    mockApi.mockReturnValue(new Promise(() => {}))
    const user = userEvent.setup()
    render(<DeviceBackupControl client={{ id: 'cl-1', backupProfile: ENABLED_PROFILE }} />)

    await user.click(screen.getByRole('button', { name: /save/i }))

    await waitFor(() => expect(screen.getByRole('checkbox')).toBeDisabled())
    expect(screen.getByRole('button', { name: /save/i })).toBeDisabled()
    expect(screen.getByRole('textbox', { name: /backup paths/i })).toBeDisabled()
  })
})

describe('DeviceBackupControl restore', () => {
  beforeEach(() => vi.restoreAllMocks());

  const client = { id: 'dev-1', backupProfile: { enabled: true, level: 'data', paths: ['/Users/data'], schedule: 'daily', retention: { daily: 30, weekly: 12, monthly: 12 } }, backupState: null } as any;

  it('lists snapshots then dispatches a restore for the selected snapshot', async () => {
    const fetchMock = vi.spyOn(api, 'apiFetch').mockImplementation(async (_url: string, opts?: any) => {
      const body = JSON.parse(opts.body);
      if (body.type === 'backup_snapshots') {
        return { ok: true, json: async () => ({ stdout: JSON.stringify([{ id: 'ab12cd', time: '2026-06-23T00:00:00Z', paths: ['/Users/data'] }]) }) } as any;
      }
      return { ok: true, json: async () => ({ stdout: JSON.stringify({ target: 'C:/GreylineRestore/ab12cd' }) }) } as any;
    });

    render(<DeviceBackupControl client={client} />);
    fireEvent.click(screen.getByRole('button', { name: /list snapshots/i }));
    await screen.findByText(/ab12cd/i);
    fireEvent.click(screen.getByLabelText(/select snapshot ab12cd/i));
    // restore-to-staging requires a confirm
    fireEvent.click(screen.getByRole('button', { name: /restore to staging/i }));
    fireEvent.click(await screen.findByRole('button', { name: /confirm restore/i }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/actions', expect.objectContaining({
        body: expect.stringContaining('"type":"backup_restore"'),
      })),
    );
  });
})
