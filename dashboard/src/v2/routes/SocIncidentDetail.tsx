import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import { getIncident, updateIncidentStatus, type IncidentDetail } from '../lib/incidents';
import { IncidentRunbookPanel } from '../panels/IncidentRunbookPanel';

const SEV_CHIP: Record<string, string> = { CRITICAL: 'bg-[#ff6369]', WARNING: 'bg-[#f0b150]', INFO: 'bg-slate-500' };
const KIND_LABEL: Record<string, string> = { endpoint_alert: 'Endpoint', email_threat: 'Email', vuln_finding: 'Vulnerability', edr_alert: 'EDR' };

export function SocIncidentDetail() {
  const { id = '' } = useParams<{ id: string }>();
  const [inc, setInc] = useState<IncidentDetail | null>(null);
  const [loadError, setLoadError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    // `live` is per effect run — unlike the shared mountedRef (reset to true on
    // every id change), it correctly discards a superseded response so incident
    // A's late fetch can't render on incident B's page (M10 stale-fetch race).
    let live = true;
    setInc(null);
    setLoadError('');
    setNote('');
    getIncident(id)
      .then((d) => { if (live) setInc(d); })
      .catch(() => { if (live) setLoadError('Could not load incident'); });
    return () => { live = false; mountedRef.current = false; };
  }, [id]);

  async function setStatus(status: 'acknowledged' | 'resolved') {
    if (busy) return;
    setBusy(true);
    try {
      await updateIncidentStatus(id, status, status === 'resolved' && note ? note : undefined);
      const fresh = await getIncident(id);
      if (mountedRef.current) setInc(fresh);
      toast.success(status === 'resolved' ? 'Incident resolved' : 'Incident acknowledged');
    } catch (err) {
      toast.error(`Update failed: ${(err as Error).message}`);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  if (loadError) return <p role="alert" className="text-[12px] text-red-400">{loadError}</p>;
  if (!inc) return <p className="text-[12px] text-slate-500">Loading…</p>;

  return (
    <div className="space-y-4 max-w-4xl mx-auto">
      <div className="flex items-center gap-3 flex-wrap">
        <Link to="/soc" className="text-[11px] text-[#707ceb] hover:underline">← SOC queue</Link>
        <span className={`text-[9px] uppercase tracking-[1px] px-1.5 py-0.5 rounded text-white font-semibold ${SEV_CHIP[inc.severity]}`}>{inc.severity}</span>
        <h1 className="text-lg text-slate-100 font-semibold">{inc.title}</h1>
        <span className="text-[11px] text-slate-500">{inc.companyName}</span>
        <span className="text-[10px] uppercase text-slate-500 ml-auto">{inc.status}</span>
      </div>

      <DataPanel title="AI assessment">
        {inc.assessmentState === 'done' && inc.assessment ? (
          <div className="px-4 py-3 space-y-2">
            <p className="text-sm text-slate-200">{inc.assessment.summary}</p>
            <p className="text-[12px] text-slate-300"><span className="text-slate-500">Recommended: </span>{inc.assessment.recommendedAction}</p>
            <p className="text-[10px] text-slate-600">confidence {inc.assessment.confidence}% · {inc.assessment.model}</p>
          </div>
        ) : (
          <p className="px-4 py-3 text-[12px] text-[#f0b150]">AI assessment unavailable — needs human review. The deterministic facts below stand on their own.</p>
        )}
      </DataPanel>

      <DataPanel title={`Signal timeline (${inc.signals.length})`}>
        <ul className="divide-y divide-white/5">
          {inc.signals.map((s) => (
            <li key={`${s.kind}:${s.refId}`} className="px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="text-[9px] uppercase tracking-[1px] px-1.5 py-0.5 rounded border border-white/10 text-slate-400">{KIND_LABEL[s.kind] || s.kind}</span>
                {s.missing ? (
                  <span className="text-[12px] text-slate-600">{s.title}</span>
                ) : (
                  <>
                    <span className={`text-[10px] uppercase ${s.severity === 'CRITICAL' ? 'text-[#ff6369]' : s.severity === 'WARNING' ? 'text-[#f0b150]' : 'text-slate-400'}`}>{s.severity}</span>
                    <span className="text-sm text-slate-200 truncate">{s.title}</span>
                    {s.link && <Link to={s.link} className="ml-auto text-[10px] text-[#707ceb] hover:underline shrink-0">open →</Link>}
                  </>
                )}
              </div>
              {!s.missing && s.detail && <p className="text-[11px] text-slate-500 mt-0.5 truncate">{s.detail}</p>}
              {!s.missing && s.occurredAt && <p className="text-[10px] text-slate-600 mt-0.5">{new Date(s.occurredAt).toLocaleString()}</p>}
            </li>
          ))}
        </ul>
      </DataPanel>

      <IncidentRunbookPanel incident={inc} />

      {inc.related && (
        <p className="text-[11px] text-slate-500">Recurrence of <Link to={`/soc/${inc.related.id}`} className="text-[#707ceb] hover:underline">{inc.related.title}</Link> ({inc.related.status})</p>
      )}

      {inc.status !== 'resolved' && (
        <div className="flex items-center gap-3">
          {inc.status === 'open' && (
            <button onClick={() => setStatus('acknowledged')} disabled={busy}
              className="text-[11px] px-3 py-1.5 rounded border border-white/10 text-slate-300 hover:border-white/25">Acknowledge</button>
          )}
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Resolution note (optional)"
            aria-label="Resolution note"
            className="flex-1 bg-black/40 border border-white/10 rounded text-[11px] text-slate-300 px-2 py-1.5" />
          <button onClick={() => setStatus('resolved')} disabled={busy}
            className="text-[11px] px-3 py-1.5 rounded border border-[#3dd68c]/40 text-[#3dd68c] hover:border-[#3dd68c]">Resolve</button>
        </div>
      )}
      {inc.status === 'resolved' && inc.resolutionNote && (
        <p className="text-[11px] text-slate-500">Resolved by {inc.resolvedBy || 'unknown'}: {inc.resolutionNote}</p>
      )}
    </div>
  );
}
