import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import {
  listIrTemplates, getRunbookByIncident, activateRunbook, updateRunbookStep,
  completeRunbook, redraftNarrative, approveNarrative, updateRunbookMeta,
  type IrTemplate, type IrRunbook,
} from '../lib/ir';

type IncidentLike = { id: string; createdAt: number; signals: Array<{ kind: string }> };

function suggestedKind(signals: Array<{ kind: string }>): 'ransomware' | 'phishing' | 'generic' {
  // Ransomware is Monitor's flagship endpoint story; endpoint signals win.
  if (signals.some((s) => s.kind === 'endpoint_alert' || s.kind === 'edr_alert')) return 'ransomware';
  if (signals.some((s) => s.kind === 'email_threat')) return 'phishing';
  return 'generic';
}

function fmtOffset(min: number): string {
  if (min === 0) return 'T+0';
  if (min < 60) return `T+${min} min`;
  if (min < 1440) return `T+${Math.round(min / 60)} hr`;
  return `T+${Math.round(min / 1440)} d`;
}

export function IncidentRunbookPanel({ incident }: { incident: IncidentLike }) {
  const [rb, setRb] = useState<IrRunbook | null>(null);
  const [templates, setTemplates] = useState<IrTemplate[]>([]);
  const [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [skipFor, setSkipFor] = useState<string>(''); // "phaseIdx:stepIdx" awaiting a skip note
  const [skipNote, setSkipNote] = useState('');
  const [narrativeText, setNarrativeText] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const mountedRef = useRef(true);
  // Tracks the last narrative text we set *programmatically* (load, redraft accepted,
  // approve). If the textarea's current value no longer matches this, the operator has
  // unsaved edits and we must not clobber them.
  const baselineRef = useRef('');

  useEffect(() => {
    mountedRef.current = true;
    setLoading(true);
    Promise.all([getRunbookByIncident(incident.id), listIrTemplates()])
      .then(([runbook, tpls]) => {
        if (!mountedRef.current) return;
        setRb(runbook);
        setTemplates(tpls);
        if (runbook?.narrative) {
          const initial = runbook.narrative.approved ?? runbook.narrative.draft ?? '';
          setNarrativeText(initial);
          baselineRef.current = initial;
        }
        const kind = suggestedKind(incident.signals);
        const suggested = tpls.find((t) => t.incidentKindHint === kind) ?? tpls[0];
        if (suggested) setSelected(suggested.id);
        setLoading(false);
      })
      .catch(() => { if (mountedRef.current) setLoading(false); });
    return () => { mountedRef.current = false; };
  }, [incident.id]);

  // Live "now at T+x" clock for the active phase — ticks every 30s, no per-step timers.
  useEffect(() => {
    const id = setInterval(() => { if (mountedRef.current) setNow(Date.now()); }, 30_000);
    return () => clearInterval(id);
  }, []);

  // True when the operator has typed something that differs from the last
  // programmatically-loaded value — an empty box is always considered safe to overwrite
  // (it's the documented "clear the box to load it" recovery path for a stale draft).
  function isDirty(): boolean {
    return narrativeText !== baselineRef.current && narrativeText.trim() !== '';
  }

  // Used by every mutation EXCEPT narrative approve: updates the runbook, and loads the
  // latest approved/draft narrative into the textarea UNLESS the operator has unsaved
  // edits — so e.g. completing a runbook shows the fresh AI draft, but ticking the POPIA
  // checkbox mid-edit never wipes an operator's in-progress narrative.
  function refreshFrom(next: IrRunbook) {
    if (!mountedRef.current) return;
    setRb(next);
    if (!isDirty()) {
      const text = next.narrative.approved ?? next.narrative.draft ?? '';
      setNarrativeText(text);
      baselineRef.current = text;
    }
  }

  async function run(fn: () => Promise<IrRunbook>, okMsg: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    try { refreshFrom(await fn()); toast.success(okMsg); return true; }
    catch (err) { toast.error(`Failed: ${(err as Error).message}`); return false; }
    finally { if (mountedRef.current) setBusy(false); }
  }

  async function handleRedraft() {
    if (busy || !rb) return;
    setBusy(true);
    try {
      const next = await redraftNarrative(rb.id);
      if (!mountedRef.current) return;
      setRb(next);
      const newDraft = next.narrative.approved ?? next.narrative.draft ?? '';
      if (!isDirty()) {
        setNarrativeText(newDraft);
        baselineRef.current = newDraft;
        toast.success('Draft refreshed');
      } else {
        toast.success('New draft available — clear the box to load it');
      }
    } catch (err) { toast.error(`Failed: ${(err as Error).message}`); }
    finally { if (mountedRef.current) setBusy(false); }
  }

  async function handleApprove() {
    if (busy || !rb) return;
    const text = narrativeText.trim();
    setBusy(true);
    try {
      const next = await approveNarrative(rb.id, text);
      if (!mountedRef.current) return;
      setRb(next);
      baselineRef.current = text;
      toast.success('Narrative approved');
    } catch (err) { toast.error(`Failed: ${(err as Error).message}`); }
    finally { if (mountedRef.current) setBusy(false); }
  }

  if (loading) return <DataPanel title="IR runbook"><p className="px-4 py-3 text-[11px] text-slate-500">Loading…</p></DataPanel>;

  if (!rb) {
    return (
      <DataPanel title="IR runbook">
        <div className="px-4 py-3 flex items-center gap-3 flex-wrap">
          <span className="text-[11px] text-slate-500">No runbook active for this incident.</span>
          <select aria-label="Runbook template" value={selected} onChange={(e) => setSelected(e.target.value)}
            className="bg-black/40 border border-white/10 rounded text-[11px] text-slate-300 px-2 py-1.5">
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <button disabled={busy || !selected} onClick={() => run(() => activateRunbook(incident.id, selected), 'Runbook activated')}
            className="text-[11px] px-3 py-1.5 rounded border border-[#707ceb]/40 text-[#707ceb] hover:border-[#707ceb]">
            Activate runbook
          </button>
        </div>
      </DataPanel>
    );
  }

  const allClosed = rb.phases.every((p) => p.steps.every((s) => s.status !== 'pending'));
  // First still-open phase gets the live "now at T+x" clock; only meaningful while active.
  const livePhaseIdx = rb.status !== 'completed' ? rb.phases.findIndex((p) => p.steps.some((s) => s.status === 'pending')) : -1;

  return (
    <DataPanel title={`IR runbook — ${rb.templateName}`}>
      <div className="px-4 py-2 border-b border-white/5 flex items-center gap-3 text-[10px] text-slate-500">
        <span>Activated by {rb.activatedBy}</span>
        <span className={`uppercase tracking-[1px] ${rb.status === 'completed' ? 'text-[#3dd68c]' : 'text-[#f0b150]'}`}>{rb.status}</span>
        {rb.status === 'completed' && (
          <Link to={`/security/ir/report/${rb.id}`} className="ml-auto text-[#707ceb] hover:underline">Open report →</Link>
        )}
      </div>

      {rb.phases.map((phase, pi) => {
        const elapsedMin = phase.completedAt ? Math.max(0, Math.round((phase.completedAt - incident.createdAt) / 60000)) : null;
        const liveElapsedMin = pi === livePhaseIdx ? Math.max(0, Math.round((now - incident.createdAt) / 60000)) : null;
        return (
          <div key={pi} className="border-b border-white/5 last:border-b-0">
            <div className="px-4 pt-3 flex items-center gap-2">
              <span className="text-[11px] font-semibold text-slate-300">{phase.title}</span>
              <span className="text-[10px] text-slate-600">target {fmtOffset(phase.targetOffsetMinutes)}</span>
              {elapsedMin !== null && (
                <span className={`text-[10px] ${elapsedMin <= phase.targetOffsetMinutes ? 'text-[#3dd68c]' : 'text-[#f0b150]'}`}>
                  closed at {fmtOffset(elapsedMin)}
                </span>
              )}
              {liveElapsedMin !== null && (
                <span className={`text-[10px] ${liveElapsedMin > phase.targetOffsetMinutes ? 'text-[#f0b150]' : 'text-slate-400'}`}>
                  now at {fmtOffset(liveElapsedMin)} / target {fmtOffset(phase.targetOffsetMinutes)}
                </span>
              )}
            </div>
            <ul className="px-4 pb-2">
              {phase.steps.map((step, si) => {
                const key = `${pi}:${si}`;
                return (
                  <li key={si} className="py-1.5 flex items-start gap-2">
                    <span className={`mt-0.5 text-[9px] uppercase tracking-[1px] px-1.5 py-0.5 rounded shrink-0 ${
                      step.status === 'done' ? 'bg-[#3dd68c]/20 text-[#3dd68c]' : step.status === 'skipped' ? 'bg-white/10 text-slate-400' : 'bg-[#f0b150]/15 text-[#f0b150]'
                    }`}>{step.status}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[12px] text-slate-200">{step.title}</p>
                      {step.description && <p className="text-[10px] text-slate-600">{step.description}</p>}
                      {step.note && <p className="text-[10px] text-slate-500 italic">note: {step.note}</p>}
                      {step.actor && step.at && <p className="text-[9px] text-slate-600">{step.actor} · {new Date(step.at).toLocaleString()}</p>}
                    </div>
                    {rb.status !== 'completed' && (
                      <div className="shrink-0 flex items-center gap-1.5">
                        {step.status === 'pending' ? (
                          <>
                            <button disabled={busy} onClick={() => run(() => updateRunbookStep(rb.id, pi, si, 'done', undefined), 'Step done')}
                              className="text-[10px] px-2 py-0.5 rounded border border-[#3dd68c]/40 text-[#3dd68c] hover:border-[#3dd68c]">Done</button>
                            <button disabled={busy} onClick={() => { setSkipFor(key); setSkipNote(''); }}
                              className="text-[10px] px-2 py-0.5 rounded border border-white/10 text-slate-400 hover:border-white/25">Skip</button>
                          </>
                        ) : (
                          <button disabled={busy} onClick={() => run(() => updateRunbookStep(rb.id, pi, si, 'pending', undefined), 'Step reopened')}
                            className="text-[10px] px-2 py-0.5 rounded border border-white/10 text-slate-500 hover:border-white/25">Reopen</button>
                        )}
                      </div>
                    )}
                    {skipFor === key && (
                      <div className="w-full flex items-center gap-2 mt-1">
                        <input value={skipNote} onChange={(e) => setSkipNote(e.target.value)} placeholder="Why is this step skipped? (required)"
                          aria-label="Skip note" className="flex-1 bg-black/40 border border-white/10 rounded text-[10px] text-slate-300 px-2 py-1" />
                        <button disabled={busy || !skipNote.trim()}
                          onClick={async () => { if (await run(() => updateRunbookStep(rb.id, pi, si, 'skipped', skipNote.trim()), 'Step skipped') && mountedRef.current) setSkipFor(''); }}
                          className="text-[10px] px-2 py-0.5 rounded border border-white/10 text-slate-300">Confirm skip</button>
                        <button onClick={() => setSkipFor('')} className="text-[10px] text-slate-500">Cancel</button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}

      {rb.status !== 'completed' && (
        <div className="px-4 py-3">
          <button disabled={busy || !allClosed} onClick={() => run(() => completeRunbook(rb.id), 'Runbook completed')}
            className="text-[11px] px-3 py-1.5 rounded border border-[#3dd68c]/40 text-[#3dd68c] hover:border-[#3dd68c] disabled:opacity-40">
            Complete runbook
          </button>
          {!allClosed && <span className="ml-2 text-[10px] text-slate-600">every step must be done or skipped first</span>}
        </div>
      )}

      {rb.status === 'completed' && (
        <div className="px-4 py-3 space-y-2 border-t border-white/5">
          <p className="text-[10px] uppercase tracking-[1px] text-slate-500">Post-incident narrative (client-visible only once approved)</p>
          {rb.narrative.draft && !rb.narrative.approved && <p className="text-[10px] text-[#f0b150]">AI draft below — edit and approve before it appears in the report.</p>}
          <textarea value={narrativeText} onChange={(e) => setNarrativeText(e.target.value)} rows={5}
            aria-label="Narrative" className="w-full bg-black/40 border border-white/10 rounded text-[11px] text-slate-300 px-2 py-1.5" />
          <div className="flex items-center gap-2 flex-wrap">
            <button disabled={busy || !narrativeText.trim()} onClick={handleApprove}
              className="text-[10px] px-2 py-1 rounded border border-[#3dd68c]/40 text-[#3dd68c]">Approve narrative</button>
            <button disabled={busy} onClick={handleRedraft}
              className="text-[10px] px-2 py-1 rounded border border-white/10 text-slate-400">Redraft with AI</button>
            <label className="text-[10px] text-slate-400 flex items-center gap-1.5 ml-auto">
              <input type="checkbox" checked={rb.popiaFlag}
                onChange={(e) => run(() => updateRunbookMeta(rb.id, { popiaFlag: e.target.checked }), 'Updated')} />
              Personal information possibly involved (POPIA)
            </label>
          </div>
          <input value={rb.recommendations} placeholder="Recommendations for the client (shown in the report)"
            aria-label="Recommendations"
            onChange={(e) => setRb({ ...rb, recommendations: e.target.value })}
            onBlur={(e) => run(() => updateRunbookMeta(rb.id, { recommendations: e.target.value }), 'Updated')}
            className="w-full bg-black/40 border border-white/10 rounded text-[11px] text-slate-300 px-2 py-1.5" />
        </div>
      )}
    </DataPanel>
  );
}
