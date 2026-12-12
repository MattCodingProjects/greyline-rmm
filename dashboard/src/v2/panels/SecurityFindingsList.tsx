import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import { getScan, updateFindingStatus, type SecurityScanDetail, type SecurityFinding } from '../lib/securityFindings';
import { SEV_COLOR } from '../lib/severity';
import { useCompanyResource } from '../hooks/useCompanyResource';

const SEV_RANK: Record<string, number> = { CRITICAL: 3, WARNING: 2, INFO: 1 };
const STATUSES = ['open', 'in_progress', 'resolved', 'ignored'] as const;
const STATUS_LABEL: Record<string, string> = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', ignored: 'Ignored' };

export function SecurityFindingsList({ scanId }: { scanId: string }) {
  const { data: scan, setData: setScan, loading, error: loadError } =
    useCompanyResource<SecurityScanDetail | null>(() => getScan(scanId), [scanId], null, 'Could not load findings');
  const [newOnly, setNewOnly] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  async function setStatus(f: SecurityFinding, status: string) {
    try {
      const updated = await updateFindingStatus(f.id, status);
      if (mountedRef.current) setScan((prev) => prev ? { ...prev, findings: prev.findings.map((x) => x.id === f.id ? updated : x) } : prev);
      toast.success(`Marked ${STATUS_LABEL[status].toLowerCase()}`);
    } catch (e) {
      toast.error(`Update failed: ${(e as Error).message}`);
    }
  }

  const findings = scan?.findings ?? [];
  const newCount = findings.filter((f) => f.isNew).length;
  // New findings first, then by severity (CRITICAL → INFO) — the freshest risks surface at the top.
  const visible = [...findings]
    .filter((f) => !newOnly || f.isNew)
    .sort((a, b) => (Number(b.isNew) - Number(a.isNew)) || ((SEV_RANK[b.severity] || 0) - (SEV_RANK[a.severity] || 0)));

  return (
    <DataPanel title={scan ? `Findings · ${scan.company} · risk ${scan.riskLevel}` : 'Findings'}>
      {loading ? (
        <p className="px-4 py-3 text-[11px] text-slate-500">Loading…</p>
      ) : loadError ? (
        <p role="alert" className="px-4 py-3 text-[11px] text-red-400">{loadError}</p>
      ) : !scan || scan.findings.length === 0 ? (
        <p className="px-4 py-3 text-[11px] text-slate-600">No findings.</p>
      ) : (
        <>
          <div className="px-4 py-2.5 border-b border-white/5 flex items-center gap-3 flex-wrap">
            <span className="text-[11px] px-2.5 py-1 rounded-full bg-[#5d69dd]/15 text-[#707ceb] border border-[#5d69dd]/30 font-medium">
              {newCount} new since last scan
            </span>
            {scan.resolvedCount > 0 && (
              <span className="text-[11px] text-[#3dd68c]">{scan.resolvedCount} resolved</span>
            )}
            {newCount > 0 && (
              <button
                onClick={() => setNewOnly((v) => !v)}
                className={`ml-auto text-[10px] px-2 py-1 rounded border transition-colors ${
                  newOnly ? 'border-[#5d69dd] text-[#707ceb]' : 'border-white/10 text-slate-400 hover:border-white/25'
                }`}
              >
                {newOnly ? 'Show all' : 'Show new only'}
              </button>
            )}
          </div>
          <ul className="divide-y divide-white/5">
            {visible.map((f) => (
              <li key={f.id} className={`px-4 py-3 ${f.isNew ? 'border-l-2 border-[#5d69dd] bg-[#5d69dd]/[0.04]' : 'border-l-2 border-transparent'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {f.isNew && (
                        <span className="text-[9px] uppercase tracking-[1px] px-1.5 py-0.5 rounded bg-[#5d69dd] text-white font-semibold">New</span>
                      )}
                      <span className={`text-[10px] uppercase tracking-[1.5px] ${SEV_COLOR[f.severity] || 'text-slate-400'}`}>
                        {f.severity}{f.deviceIp ? ` · ${f.deviceIp}` : ''}
                      </span>
                    </div>
                    <p className="text-sm text-slate-200 mt-0.5">{f.title}</p>
                    <p className="text-[11px] text-slate-500">{f.recommendation}</p>
                  </div>
                  <div className="flex gap-1 shrink-0">
                    {STATUSES.map((s) => (
                      <button
                        key={s}
                        onClick={() => setStatus(f, s)}
                        disabled={f.status === s}
                        className={`text-[10px] px-2 py-1 rounded border ${
                          f.status === s ? 'border-[#5d69dd] text-[#707ceb]' : 'border-white/10 text-slate-400 hover:border-white/20'
                        }`}
                      >
                        {STATUS_LABEL[s]}
                      </button>
                    ))}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </DataPanel>
  );
}
