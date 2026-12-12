import { useEffect, useState } from 'react'
import { verifyAudit, attestCheckpoint } from '../../api'
import { panelClass } from '../primitives/GlowCard'
import { StatusDot } from '../primitives/StatusDot'
import { Button } from '../ui/button'
import { cn } from '../primitives/cn'

type VerifyResult = {
  internal: { ok: boolean; brokenAtSeq: number | null }
  anchored: {
    ok: boolean; configured: boolean; source: string; checked?: number
    reason?: string | null; tamperAtSeq?: number | null
    quarantine?: boolean; shape?: string
  }
}

type Derived = { severity: 'crit' | 'warn' | 'ok' | 'idle'; text: string; degraded: boolean; quarantine: boolean }

function derive(r: VerifyResult): Derived {
  if (!r.internal.ok) {
    return { severity: 'crit', text: `TAMPER: internal chain broken at seq ${r.internal.brokenAtSeq}`, degraded: false, quarantine: false }
  }
  const a = r.anchored
  if (!a.ok && a.quarantine) {
    return { severity: 'warn', text: 'Checkpoint awaiting operator attestation', degraded: false, quarantine: true }
  }
  if (!a.ok) {
    return { severity: 'crit', text: `TAMPER: ${a.reason} at seq ${a.tamperAtSeq}`, degraded: false, quarantine: false }
  }
  if (!a.configured) {
    return { severity: 'idle', text: 'Audit chain verified · anchoring not configured', degraded: false, quarantine: false }
  }
  return {
    severity: 'ok',
    text: `Audit chain verified · anchored to PSR (${a.checked ?? 0} anchors checked)`,
    degraded: a.source === 'local',
    quarantine: false,
  }
}

export function AuditChainPanel() {
  const [result, setResult] = useState<VerifyResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showDetails, setShowDetails] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  async function runVerify() {
    setBusy(true)
    setError(null)
    try { setResult(await verifyAudit()) }
    catch (e: unknown) { setError(e instanceof Error ? e.message : 'verification request failed') }
    finally { setBusy(false) }
  }

  useEffect(() => { runVerify() }, [])

  async function doAttest() {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await attestCheckpoint()
      setConfirming(false)
      setNotice('Checkpoint attested — re-verifying.')
      await runVerify()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'attest request failed')
    } finally {
      setBusy(false)
    }
  }

  const d = result ? derive(result) : null

  return (
    <section aria-labelledby="auditchain-heading" className={cn(panelClass, 'px-5 py-4 space-y-3')}>
      <div className="flex items-center gap-3">
        <h2 id="auditchain-heading" className="text-[10px] uppercase tracking-wider text-ink-muted">
          Audit chain
        </h2>
        <Button variant="ghost" size="sm" className="ml-auto" disabled={busy} onClick={runVerify}>
          Verify now
        </Button>
      </div>

      {!result && !error && <p className="text-sm text-ink-muted">Verifying…</p>}

      {d && (
        <div className="flex items-center gap-2 text-sm">
          <StatusDot severity={d.severity} label={d.severity === 'ok' || d.severity === 'idle' ? 'verified' : 'attention required'} />
          <span className={cn(d.severity === 'crit' && 'text-severity-crit font-semibold', d.severity === 'warn' && 'text-severity-warn')}>
            {d.text}
          </span>
          {d.degraded && <span className="text-severity-warn text-xs">· degraded (PSR unreachable)</span>}
          <button
            className="ml-auto text-xs text-ink-muted hover:text-ink-text"
            onClick={() => setShowDetails(v => !v)}
          >
            Details {showDetails ? '▴' : '▾'}
          </button>
        </div>
      )}

      {showDetails && result && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-ink-muted border-t border-white/[0.06] pt-3">
          <dt>Internal</dt><dd>{result.internal.ok ? 'ok' : `broken at seq ${result.internal.brokenAtSeq}`}</dd>
          <dt>Anchored</dt><dd>{String(result.anchored.ok)} (configured: {String(result.anchored.configured)})</dd>
          <dt>Source</dt><dd>{result.anchored.source}</dd>
          <dt>Checked</dt><dd>{result.anchored.checked ?? '—'}</dd>
          {result.anchored.reason && (<><dt>Reason</dt><dd>{result.anchored.reason}</dd></>)}
          {result.anchored.tamperAtSeq != null && (<><dt>At seq</dt><dd>{result.anchored.tamperAtSeq}</dd></>)}
          {result.anchored.shape && (<><dt>Shape</dt><dd>{result.anchored.shape}</dd></>)}
        </dl>
      )}

      {d?.quarantine && !confirming && (
        <Button variant="destructive" size="sm" disabled={busy} onClick={() => setConfirming(true)}>
          Attest checkpoint…
        </Button>
      )}

      {d?.quarantine && confirming && (
        <div className="space-y-2 border border-severity-crit/25 rounded-lg p-3">
          <p className="text-xs text-ink-text">
            Attesting blesses the current chain boundary as legitimate. Inspect the chain
            against R2 backups first. This action is recorded in the audit log.
          </p>
          <div className="flex gap-2 justify-end">
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="destructive-solid" size="sm" disabled={busy} onClick={doAttest}>Confirm attest</Button>
          </div>
        </div>
      )}

      {notice && <p className="text-xs text-severity-ok">{notice}</p>}
      {error && <p className="text-xs text-severity-crit">{error}</p>}
    </section>
  )
}
