import { useEffect, useRef, useState } from 'react'
import { ClipboardCopy, Check } from 'lucide-react'
import {
  listEnrollmentCodes,
  createEnrollmentCode,
  revokeEnrollmentCode,
  type EnrollmentCode,
  type EnrollmentCodeStatus,
} from '../lib/enrollmentCodes'
import { useCompanies } from '../hooks/useCompanies'
import { DataPanel } from '../primitives/DataPanel'
import { cn } from '../primitives/cn'

// ── Status badge ──────────────────────────────────────────────────────────────

const STATUS_STYLES: Record<EnrollmentCodeStatus, string> = {
  active:    'bg-emerald-950/60 text-emerald-300 border-emerald-800/40',
  expired:   'bg-slate-800/60 text-slate-400 border-slate-700/40',
  exhausted: 'bg-amber-950/60 text-amber-300 border-amber-800/40',
  revoked:   'bg-red-950/60 text-red-400 border-red-900/40',
}

function StatusBadge({ status }: { status: EnrollmentCodeStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wider border',
        STATUS_STYLES[status],
      )}
    >
      {status.toUpperCase()}
    </span>
  )
}

// ── One-time code reveal ───────────────────────────────────────────────────────

function CodeReveal({ code, onDismiss }: { code: string; onDismiss: () => void }) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    await navigator.clipboard.writeText(code)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div
      role="alert"
      aria-live="polite"
      className="rounded-md border border-emerald-800/50 bg-emerald-950/40 p-4 space-y-2"
    >
      <p className="text-xs font-medium text-emerald-200">Enrollment code generated</p>
      <p className="text-[11px] text-amber-300">
        This code is shown <strong>once</strong> — copy it now. It will not be displayed again.
      </p>
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded bg-black/40 border border-white/10 px-3 py-2 font-mono text-sm text-emerald-300 select-all">
          {code}
        </code>
        <button
          type="button"
          onClick={copy}
          aria-label="Copy enrollment code"
          className="rounded-md border border-white/15 p-2 text-slate-300 hover:bg-white/5"
        >
          {copied ? (
            <Check className="size-4 text-emerald-400" aria-hidden />
          ) : (
            <ClipboardCopy className="size-4" aria-hidden />
          )}
        </button>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="text-[11px] text-slate-500 hover:text-slate-300"
      >
        I have saved this code — dismiss
      </button>
    </div>
  )
}

// ── Generate form ─────────────────────────────────────────────────────────────

type FormState = {
  companyId: string
  maxUses: string
  ttlHours: string
  label: string
}

const DEFAULTS: FormState = { companyId: '', maxUses: '1', ttlHours: '24', label: '' }

function GenerateForm({
  onCreated,
}: {
  onCreated: (result: { code: string; record: EnrollmentCode }) => void
}) {
  const companies = useCompanies()
  const [form, setForm] = useState<FormState>(DEFAULTS)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function field<K extends keyof FormState>(key: K) {
    return (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setForm(prev => ({ ...prev, [key]: e.target.value }))
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const maxUses = Number(form.maxUses)
    const ttlHours = Number(form.ttlHours)
    if (!form.companyId) { setError('Select a company'); return }
    if (!maxUses || maxUses < 1 || maxUses > 500) { setError('Max uses must be 1–500'); return }
    if (!ttlHours || ttlHours < 1 || ttlHours > 720) { setError('Expiry must be 1–720 hours'); return }
    setBusy(true); setError('')
    try {
      const result = await createEnrollmentCode({
        companyId: form.companyId,
        maxUses,
        ttlHours,
        label: form.label.trim() || undefined,
      })
      setForm(DEFAULTS)
      onCreated(result)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create code')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="p-4 space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="sm:col-span-2 space-y-1">
          <label htmlFor="ec-company" className="text-[11px] text-slate-400">
            Company
          </label>
          <select
            id="ec-company"
            value={form.companyId}
            onChange={field('companyId')}
            disabled={busy}
            className="w-full rounded-md bg-black/30 border border-white/10 px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-50"
          >
            <option value="">— select company —</option>
            {companies.map(c => (
              <option key={c.id} value={c.id}>
                {c.name ?? c.id}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="ec-max-uses" className="text-[11px] text-slate-400">
            Max uses (1–500)
          </label>
          <input
            id="ec-max-uses"
            type="number"
            min={1}
            max={500}
            value={form.maxUses}
            onChange={field('maxUses')}
            disabled={busy}
            className="w-full rounded-md bg-black/30 border border-white/10 px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-50"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="ec-ttl" className="text-[11px] text-slate-400">
            Expires after (hours, 1–720)
          </label>
          <input
            id="ec-ttl"
            type="number"
            min={1}
            max={720}
            value={form.ttlHours}
            onChange={field('ttlHours')}
            disabled={busy}
            className="w-full rounded-md bg-black/30 border border-white/10 px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-50"
          />
        </div>

        <div className="sm:col-span-2 space-y-1">
          <label htmlFor="ec-label" className="text-[11px] text-slate-400">
            Label (optional)
          </label>
          <input
            id="ec-label"
            type="text"
            maxLength={128}
            placeholder="e.g. Branch office rollout"
            value={form.label}
            onChange={field('label')}
            disabled={busy}
            className="w-full rounded-md bg-black/30 border border-white/10 px-3 py-1.5 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:ring-1 focus:ring-white/20 disabled:opacity-50"
          />
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-[11px] text-red-400">
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={busy}
        className="rounded-md bg-accent/20 border border-accent/40 px-3 py-1.5 text-xs font-medium text-accent-light hover:bg-accent/30 disabled:opacity-50"
      >
        {busy ? 'Generating…' : 'Generate code'}
      </button>
    </form>
  )
}

// ── Code list row ──────────────────────────────────────────────────────────────

function CodeRow({
  code,
  onRevoked,
}: {
  code: EnrollmentCode
  onRevoked: (id: string) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const isRevocable = code.status === 'active'
  const expiry = new Date(code.expiresAt).toLocaleString()

  async function revoke() {
    setBusy(true); setError('')
    try {
      await revokeEnrollmentCode(code.id)
      onRevoked(code.id)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Revoke failed')
      setConfirming(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="px-4 py-3 border-b border-white/5 last:border-0 space-y-1.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2 flex-wrap">
            <StatusBadge status={code.status} />
            <span className="text-sm text-slate-200 truncate">
              {code.companyName}
            </span>
            {code.label ? (
              <span className="text-[11px] text-slate-500">— {code.label}</span>
            ) : null}
          </div>
          <div className="text-[11px] text-slate-500">
            {code.usedCount}/{code.maxUses} uses · expires {expiry}
          </div>
        </div>

        {isRevocable ? (
          confirming ? (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={busy}
                onClick={revoke}
                aria-label={`Confirm revoke code for ${code.companyName}`}
                className="rounded-md bg-red-900/40 border border-red-800/40 px-2.5 py-1 text-[11px] font-medium text-red-300 hover:bg-red-900/60 disabled:opacity-50"
              >
                {busy ? 'Revoking…' : 'Confirm'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => { setConfirming(false); setError('') }}
                className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-400 hover:bg-white/5 disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => { setConfirming(true); setError('') }}
              aria-label={`Revoke code for ${code.companyName}`}
              className="shrink-0 rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-400 hover:text-red-400 hover:border-red-900/40 hover:bg-red-950/30"
            >
              Revoke
            </button>
          )
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-[11px] text-red-400">
          {error}
        </p>
      ) : null}
    </div>
  )
}

// ── Panel ──────────────────────────────────────────────────────────────────────

export function EnrollmentCodesPanel() {
  const [codes, setCodes] = useState<EnrollmentCode[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [newCode, setNewCode] = useState<string | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    listEnrollmentCodes()
      .then(list => { if (mountedRef.current) { setCodes(list); setLoading(false) } })
      .catch(() => { if (mountedRef.current) { setLoadError('Could not load codes'); setLoading(false) } })
    return () => { mountedRef.current = false }
  }, [])

  function handleCreated(result: { code: string; record: EnrollmentCode }) {
    setNewCode(result.code)
    setCodes(prev => [result.record, ...prev])
  }

  function handleRevoked(id: string) {
    setCodes(prev =>
      prev.map(c => (c.id === id ? { ...c, status: 'revoked' as const } : c)),
    )
  }

  return (
    <DataPanel title="Enrollment codes">
      <div className="divide-y divide-white/5">
        {/* Generate form */}
        <GenerateForm onCreated={handleCreated} />

        {/* One-time code reveal */}
        {newCode ? (
          <div className="p-4">
            <CodeReveal code={newCode} onDismiss={() => setNewCode(null)} />
          </div>
        ) : null}

        {/* Code list */}
        <div>
          {loading ? (
            <p className="px-4 py-3 text-[11px] text-slate-500">Loading…</p>
          ) : loadError ? (
            <p role="alert" className="px-4 py-3 text-[11px] text-red-400">
              {loadError}
            </p>
          ) : codes.length === 0 ? (
            <p className="px-4 py-3 text-[11px] text-slate-600">No enrollment codes yet.</p>
          ) : (
            codes.map(c => (
              <CodeRow key={c.id} code={c} onRevoked={handleRevoked} />
            ))
          )}
        </div>
      </div>
    </DataPanel>
  )
}
