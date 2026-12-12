import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import { listEmailEvents, markEmailEventReviewed, ingestEmailPayload, type EmailEvent } from '../lib/emailSecurity';
import { SEV_COLOR, CLASS_RANK } from '../lib/severity';
import { useCompanyResource } from '../hooks/useCompanyResource';

export function EmailSecurityPanel({ companyId }: { companyId: string }) {
  const { data: events, setData: setEvents, loading, error: loadError, refresh } =
    useCompanyResource(() => listEmailEvents(companyId), [companyId], [] as EmailEvent[], 'Could not load email events');
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => { mountedRef.current = false; }, []);

  async function onFile(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    try {
      const payload = JSON.parse(await file.text());
      const r = await ingestEmailPayload(companyId, payload);
      toast.success(`Ingested ${r.total} events · ${r.escalated} escalated`);
      refresh();
    } catch (err) {
      toast.error(`Ingest failed: ${(err as Error).message}`);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function review(e: EmailEvent) {
    try {
      const updated = await markEmailEventReviewed(e.id);
      if (mountedRef.current) setEvents((prev) => prev.map((x) => x.id === e.id ? updated : x));
      toast.success('Marked reviewed');
    } catch (err) {
      toast.error(`Update failed: ${(err as Error).message}`);
    }
  }

  const blocked = events.filter((e) => e.action === 'blocked').length;
  const quarantined = events.filter((e) => e.action === 'quarantined').length;
  const escalated = events.filter((e) => e.triageClass === 'escalate').length;
  // Escalated first, then notable, then the rest; newest within.
  const visible = [...events].sort(
    (a, b) => ((CLASS_RANK[b.triageClass || ''] || 0) - (CLASS_RANK[a.triageClass || ''] || 0)) || (b.detectedAt - a.detectedAt),
  );

  return (
    <DataPanel title="Email security">
      <div className="px-4 py-3 border-b border-white/5 flex items-center gap-4 flex-wrap">
        <span className="text-[11px] text-slate-400">{blocked} blocked</span>
        <span className="text-[11px] text-slate-400">{quarantined} quarantined</span>
        <span className="text-[11px] text-[#ff6369]">{escalated} escalated</span>
        <input ref={inputRef} type="file" accept="application/json,.json" className="hidden"
          onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
        <button onClick={() => !busy && inputRef.current?.click()} disabled={busy}
          className="ml-auto text-[10px] px-2 py-1 rounded border border-white/10 text-slate-300 hover:border-white/25">
          {busy ? 'Ingesting…' : 'Upload provider export'}
        </button>
        <Link to={`/security/email/digest/${companyId}`} className="text-[10px] text-[#707ceb] hover:underline">Open digest →</Link>
      </div>
      {loading ? (
        <p className="px-4 py-3 text-[11px] text-slate-500">Loading…</p>
      ) : loadError ? (
        <p role="alert" className="px-4 py-3 text-[11px] text-red-400">{loadError}</p>
      ) : events.length === 0 ? (
        <p className="px-4 py-3 text-[11px] text-slate-600">No email threats recorded yet.</p>
      ) : (
        <ul className="divide-y divide-white/5">
          {visible.map((e) => (
            <li key={e.id} className={`px-4 py-3 ${e.triageClass === 'escalate' ? 'border-l-2 border-[#ff6369] bg-[#ff6369]/[0.04]' : 'border-l-2 border-transparent'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {e.triageClass === 'escalate' && <span className="text-[9px] uppercase tracking-[1px] px-1.5 py-0.5 rounded bg-[#ff6369] text-white font-semibold">Escalate</span>}
                    <span className={`text-[10px] uppercase tracking-[1.5px] ${SEV_COLOR[e.severity] || 'text-slate-400'}`}>
                      {e.type} · {e.action}
                    </span>
                  </div>
                  <p className="text-sm text-slate-200 mt-0.5 truncate">{e.subject}</p>
                  <p className="text-[11px] text-slate-500">From {e.sender} → {e.recipient}{e.triageReason ? ` · ${e.triageReason}` : ''}</p>
                </div>
                <div className="shrink-0">
                  <button onClick={() => review(e)} disabled={e.reviewed}
                    className={`text-[10px] px-2 py-1 rounded border ${e.reviewed ? 'border-[#3dd68c] text-[#3dd68c]' : 'border-white/10 text-slate-400 hover:border-white/20'}`}>
                    {e.reviewed ? 'Reviewed' : 'Mark reviewed'}
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </DataPanel>
  );
}
