import { useState } from 'react'
import { HardDrive } from 'lucide-react'
import { apiFetch } from '../../api'
import { signedActionBody } from '../lib/operatorDispatch'
import type { BackupProfile, BackupState, Client } from '../providers/fleetReducer'
import { DataPanel } from '../primitives/DataPanel'

const DEFAULT_RETENTION = { daily: 30, weekly: 12, monthly: 12 }

const EMPTY: BackupProfile = {
  enabled: false,
  level: 'data',
  paths: [],
  schedule: 'daily',
  retention: DEFAULT_RETENTION,
}

type Props = {
  client: Pick<Client, 'id' | 'backupProfile' | 'backupState'>
}

async function patchProfile(clientId: string, profile: BackupProfile): Promise<void> {
  const res = await apiFetch(`/api/clients/${clientId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ backupProfile: profile }),
  })
  if (!res.ok) {
    const msg = await res.json().then((b: any) => b.error).catch(() => '')
    throw new Error(msg || `Failed (HTTP ${res.status})`)
  }
}

function formatRelativeTime(ms: number): string {
  const diff = Date.now() - ms
  const minutes = Math.floor(diff / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

function pathsToText(paths: string[]): string {
  return paths.join('\n')
}

function textToPaths(text: string): string[] {
  return text
    .split('\n')
    .map(p => p.trim())
    .filter(Boolean)
}

export function DeviceBackupControl({ client }: Props) {
  const saved: BackupProfile = { ...EMPTY, ...(client.backupProfile ?? undefined) }
  const backupState: BackupState | null = (client.backupState as BackupState | null | undefined) ?? null

  const [enabled, setEnabled] = useState(saved.enabled)
  const [pathsText, setPathsText] = useState(pathsToText(saved.paths))
  const [schedule, setSchedule] = useState(saved.schedule)
  const [retention, setRetention] = useState(saved.retention)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  type Snapshot = { id: string; time: string; paths: string[] }
  const [snapshots, setSnapshots] = useState<Snapshot[] | null>(null)
  const [selectedSnap, setSelectedSnap] = useState<string>('')
  const [restoreMsg, setRestoreMsg] = useState<string>('')
  const [confirmRestore, setConfirmRestore] = useState(false)
  const [restoreBusy, setRestoreBusy] = useState(false)

  async function dispatchRestore(type: string, payload: Record<string, unknown>): Promise<any> {
    const res = await apiFetch('/api/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(await signedActionBody(client.id, type, payload, { wait: true })),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `Failed (HTTP ${res.status})`)
    return data
  }

  async function listSnapshots() {
    setRestoreBusy(true); setRestoreMsg('')
    setSelectedSnap('')
    setConfirmRestore(false)
    try {
      const data = await dispatchRestore('backup_snapshots', {})
      setSnapshots(JSON.parse(data.stdout || '[]'))
    } catch (e: any) {
      setRestoreMsg(e.message || 'Could not list snapshots')
    } finally {
      setRestoreBusy(false)
    }
  }

  async function runRestore(type: 'backup_test_restore' | 'backup_restore') {
    setRestoreBusy(true); setRestoreMsg(''); setConfirmRestore(false)
    try {
      const data = await dispatchRestore(type, selectedSnap ? { snapshotId: selectedSnap } : {})
      const out = JSON.parse(data.stdout || '{}')
      setRestoreMsg(type === 'backup_restore' ? `Restored to ${out.target}` : `Verified: ${out.verified ? 'ok' : 'failed'}`)
    } catch (e: any) {
      setRestoreMsg(e.message || 'Restore failed')
    } finally {
      setRestoreBusy(false)
    }
  }

  async function save() {
    const base = { ...EMPTY, ...(client.backupProfile ?? undefined) }
    const profile: BackupProfile = {
      ...base,
      enabled,
      paths: textToPaths(pathsText),
      schedule,
      retention,
    }
    setBusy(true); setError('')
    try {
      await patchProfile(client.id, profile)
    } catch (e: any) {
      setError(e.message || 'Could not save backup profile')
    } finally {
      setBusy(false)
    }
  }

  function handleToggle(isEnabled: boolean) {
    setEnabled(isEnabled)
  }

  const isFailed = backupState?.lastStatus === 'failed'
  const isOk = backupState?.lastStatus === 'ok'

  return (
    <DataPanel title="Backup">
      <section aria-label="Backup" className="p-4 space-y-3">
        <label className="flex items-center gap-2 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={e => handleToggle(e.target.checked)}
            className="size-4 rounded border-white/20 bg-black/30 accent-accent disabled:opacity-50"
          />
          <HardDrive className="size-4 text-slate-400" aria-hidden />
          <span>Enable backup for this device</span>
        </label>

        {enabled ? (
          <div className="space-y-3">
            <div>
              <label
                htmlFor="backup-paths"
                className="block text-[10px] uppercase tracking-[1.5px] text-slate-500 mb-1"
              >
                Backup paths
              </label>
              <textarea
                id="backup-paths"
                value={pathsText}
                disabled={busy}
                onChange={e => setPathsText(e.target.value)}
                placeholder={'C:/Users\nD:/data'}
                rows={4}
                className="w-full rounded bg-black/30 px-2 py-1 text-sm outline-none border border-white/10 disabled:opacity-50 resize-y font-mono"
              />
              <p className="text-[10px] text-slate-500 mt-0.5">One path per line</p>
            </div>

            <div className="flex gap-4 flex-wrap">
              <div>
                <label
                  htmlFor="backup-schedule"
                  className="block text-[10px] uppercase tracking-[1.5px] text-slate-500 mb-1"
                >
                  Schedule
                </label>
                <select
                  id="backup-schedule"
                  value={schedule}
                  disabled={busy}
                  onChange={e => setSchedule(e.target.value)}
                  className="rounded bg-black/30 px-2 py-1 text-sm border border-white/10 text-slate-200 disabled:opacity-50"
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </div>

              <div>
                <div className="text-[10px] uppercase tracking-[1.5px] text-slate-500 mb-1">Retention</div>
                <div className="flex gap-2 items-center text-xs text-slate-300">
                  <input
                    type="number"
                    aria-label="Daily retention"
                    min={1}
                    max={365}
                    value={retention.daily}
                    disabled={busy}
                    onChange={e => setRetention(r => ({ ...r, daily: Math.max(1, Math.floor(Number(e.target.value) || 1)) }))}
                    className="w-14 rounded bg-black/30 px-2 py-1 text-sm border border-white/10 disabled:opacity-50"
                  />
                  <span>daily</span>
                  <input
                    type="number"
                    aria-label="Weekly retention"
                    min={1}
                    max={104}
                    value={retention.weekly}
                    disabled={busy}
                    onChange={e => setRetention(r => ({ ...r, weekly: Math.max(1, Math.floor(Number(e.target.value) || 1)) }))}
                    className="w-14 rounded bg-black/30 px-2 py-1 text-sm border border-white/10 disabled:opacity-50"
                  />
                  <span>weekly</span>
                  <input
                    type="number"
                    aria-label="Monthly retention"
                    min={1}
                    max={60}
                    value={retention.monthly}
                    disabled={busy}
                    onChange={e => setRetention(r => ({ ...r, monthly: Math.max(1, Math.floor(Number(e.target.value) || 1)) }))}
                    className="w-14 rounded bg-black/30 px-2 py-1 text-sm border border-white/10 disabled:opacity-50"
                  />
                  <span>monthly</span>
                </div>
              </div>
            </div>

            <div className="border-t border-white/10 pt-3 space-y-2">
              <div className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Restore</div>
              <button type="button" disabled={restoreBusy} onClick={listSnapshots}
                className="rounded bg-white/[0.04] border border-white/[0.09] text-[#c9cbd0] hover:bg-white/[0.07] px-3 py-1.5 text-xs disabled:opacity-50">List snapshots</button>

              {snapshots ? (
                <ul className="space-y-1 max-h-40 overflow-auto">
                  {snapshots.map(s => (
                    <li key={s.id} className="flex items-center gap-2 text-xs text-slate-300">
                      <input type="radio" name="snap" aria-label={`Select snapshot ${s.id}`}
                        checked={selectedSnap === s.id} onChange={() => setSelectedSnap(s.id)} />
                      <span className="font-mono">{s.id}</span>
                      <span className="text-slate-500">{s.time}</span>
                    </li>
                  ))}
                </ul>
              ) : null}

              {snapshots && snapshots.length > 0 ? (
                <div className="flex gap-2 items-center">
                  <button type="button" disabled={restoreBusy || !selectedSnap} onClick={() => runRestore('backup_test_restore')}
                    className="rounded bg-white/[0.04] border border-white/[0.09] text-[#c9cbd0] hover:bg-white/[0.07] px-3 py-1.5 text-xs disabled:opacity-50">Test restore</button>
                  {confirmRestore ? (
                    <button type="button" disabled={restoreBusy} onClick={() => runRestore('backup_restore')}
                      className="rounded bg-severity-crit text-white hover:bg-[#e5555b] px-3 py-1.5 text-xs">Confirm restore</button>
                  ) : (
                    <button type="button" disabled={restoreBusy || !selectedSnap} onClick={() => setConfirmRestore(true)}
                      className="rounded border border-severity-crit/40 text-severity-crit bg-transparent hover:bg-severity-crit/10 px-3 py-1.5 text-xs disabled:opacity-50">Restore to staging</button>
                  )}
                </div>
              ) : null}

              {restoreMsg ? <p className="text-[11px] text-slate-400">{restoreMsg}</p> : null}
            </div>

          </div>
        ) : null}

        <button
          type="button"
          disabled={busy}
          onClick={save}
          className="rounded bg-gradient-to-b from-accent-light to-accent text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_4px_14px_rgba(93,105,221,0.28)] hover:from-[#7d88f0] hover:to-[#6672e4] px-3 py-1.5 text-xs disabled:opacity-50"
        >
          Save
        </button>

        {error ? <p role="alert" className="text-[11px] text-red-400">{error}</p> : null}

        {backupState ? (
          <div className="text-[11px] space-y-0.5">
            {isFailed ? (
              <>
                <p className="text-red-400">Last backup: failed</p>
                {backupState.lastError ? (
                  <p className="text-red-400/70">{backupState.lastError}</p>
                ) : null}
              </>
            ) : isOk && backupState.lastBackupAt ? (
              <p className="text-emerald-400">
                Last backup: {formatRelativeTime(backupState.lastBackupAt)}
              </p>
            ) : null}
          </div>
        ) : null}
      </section>
    </DataPanel>
  )
}
