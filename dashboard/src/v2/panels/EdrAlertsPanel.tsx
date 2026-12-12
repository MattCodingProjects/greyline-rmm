import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import { listEdrAlerts, markEdrAlertReviewed, ingestEdrPayload, type EdrAlert } from '../lib/edrSecurity';
import { SEV_COLOR, CLASS_RANK } from '../lib/severity';
import { useCompanyResource } from '../hooks/useCompanyResource';

export function EdrAlertsPanel({ companyId }: { companyId: string }) {
  const { data: alerts, setData: setAlerts, loading, error: loadError, refresh } =
    useCompanyResource(() => listEdrAlerts(companyId), [companyId], [] as EdrAlert[], 'Could not load EDR alerts');
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => { mountedRef.current = false; }, []);

  async function onFile(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    try {
      const payload = JSON.parse(await file.text());
      const r = await ingestEdrPayload(companyId, payload);
      // total counts FRESH rows only, so a re-sync-only upload would otherwise
      // read as "Ingested 0 alerts" — i.e. nothing happened. Report the re-sync
      // work too, but only when there is some.
      const parts = [`Ingested ${r.total} alerts`, `${r.escalated} escalated`];
      if (r.resynced) parts.push(`${r.resynced} re-synced`);
      if (r.reactivated) parts.push(`${r.reactivated} re-activated`);
      toast.success(parts.join(' · '));
      refresh();
    } catch (err) {
      toast.error(`Ingest failed: ${(err as Error).message}`);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function review(a: EdrAlert) {
    try {
      const updated = await markEdrAlertReviewed(a.id);
      if (mountedRef.current) setAlerts((prev) => prev.map((x) => x.id === a.id ? updated : x));
      toast.success('Marked reviewed');
    } catch (err) {
      toast.error(`Update failed: ${(err as Error).message}`);
    }
  }

  const active = alerts.filter((a) => a.status === 'active').length;
  const critical = alerts.filter((a) => a.severity === 'CRITICAL').length;
  const escalated = alerts.filter((a) => a.triageClass === 'escalate').length;
  // Escalated first, then notable, then the rest; newest within.
  const visible = [...alerts].sort(
    (a, b) => ((CLASS_RANK[b.triageClass || ''] || 0) - (CLASS_RANK[a.triageClass || ''] || 0)) || (b.detectedAt - a.detectedAt),
  );

  return (
    <DataPanel title="EDR alerts">
      <div className="px-4 py-3 border-b border-white/5 flex items-center gap-4 flex-wrap">
        <span className="text-[11px] text-slate-400">{active} active</span>
        <span className="text-[11px] text-[#ff6369]">{critical} critical</span>
        <span className="text-[11px] text-[#ff6369]">{escalated} escalated</span>
        <input ref={inputRef} type="file" accept="application/json,.json" className="hidden"
          onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
        <button onClick={() => !busy && inputRef.current?.click()} disabled={busy}
          className="ml-auto text-[10px] px-2 py-1 rounded border border-white/10 text-slate-300 hover:border-white/25">
          {busy ? 'Ingesting…' : 'Upload Defender export'}
        </button>
      </div>
      {loading ? (
        <p className="px-4 py-3 text-[11px] text-slate-500">Loading…</p>
      ) : loadError ? (
        <p role="alert" className="px-4 py-3 text-[11px] text-red-400">{loadError}</p>
      ) : alerts.length === 0 ? (
        <p className="px-4 py-3 text-[11px] text-slate-600">No EDR alerts recorded yet.</p>
      ) : (
        <ul className="divide-y divide-white/5">
          {visible.map((a) => (
            <li key={a.id} className={`px-4 py-3 ${a.triageClass === 'escalate' ? 'border-l-2 border-[#ff6369] bg-[#ff6369]/[0.04]' : 'border-l-2 border-transparent'}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {a.triageClass === 'escalate' && <span className="text-[9px] uppercase tracking-[1px] px-1.5 py-0.5 rounded bg-[#ff6369] text-white font-semibold">Escalate</span>}
                    <span className={`text-[10px] uppercase tracking-[1.5px] ${SEV_COLOR[a.severity] || 'text-slate-400'}`}>
                      {a.severity} · {a.status}{a.vendorSeverity ? ` · vendor: ${a.vendorSeverity}` : ''}
                    </span>
                  </div>
                  <p className="text-sm text-slate-200 mt-0.5 truncate">{a.title}</p>
                  <p className="text-[11px] text-slate-500">
                    {[a.deviceName, a.user].filter(Boolean).join(' · ') || 'no device/user evidence'}
                    {a.triageReason ? ` · ${a.triageReason}` : ''}
                  </p>
                </div>
                <div className="shrink-0">
                  <button onClick={() => review(a)} disabled={a.reviewed}
                    className={`text-[10px] px-2 py-1 rounded border ${a.reviewed ? 'border-[#3dd68c] text-[#3dd68c]' : 'border-white/10 text-slate-400 hover:border-white/20'}`}>
                    {a.reviewed ? 'Reviewed' : 'Mark reviewed'}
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
