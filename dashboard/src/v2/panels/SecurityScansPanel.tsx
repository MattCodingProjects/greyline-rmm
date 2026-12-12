import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { UploadCloud } from 'lucide-react';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import { listScans, ingestScan, type SecurityScanSummary } from '../lib/securityFindings';
import { useCompanyResource } from '../hooks/useCompanyResource';

export function SecurityScansPanel({ companyId }: { companyId: string }) {
  const { data: scans, loading, error: loadError, refresh } =
    useCompanyResource(() => listScans(companyId), [companyId], [] as SecurityScanSummary[], 'Could not load scans');
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const mountedRef = useRef(true);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => { mountedRef.current = false; }, []);

  async function handleFile(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    try {
      const report = JSON.parse(await file.text());
      const r = await ingestScan(companyId, report);
      toast.success(`Scan ingested: ${r.newCount} new, ${r.resolvedCount} resolved`);
      refresh();
    } catch (err) {
      toast.error(`Ingest failed: ${(err as Error).message}`);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    handleFile(e.dataTransfer.files?.[0]);
  }

  return (
    <DataPanel title="Security scans">
      <div className="p-4 border-b border-white/5">
        <input
          ref={inputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => { handleFile(e.target.files?.[0]); e.target.value = ''; }}
        />
        <div
          role="button"
          tabIndex={0}
          onClick={() => !busy && inputRef.current?.click()}
          onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !busy) inputRef.current?.click(); }}
          onDragOver={(e) => { e.preventDefault(); if (!busy) setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
          className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed py-10 text-center transition-colors ${
            busy
              ? 'opacity-60 pointer-events-none border-white/10'
              : dragOver
                ? 'border-[#5d69dd] bg-[#5d69dd]/10 cursor-copy'
                : 'border-white/10 hover:border-white/25 hover:bg-white/[0.02] cursor-pointer'
          }`}
        >
          <UploadCloud size={26} strokeWidth={1.5} className={dragOver ? 'text-[#707ceb]' : 'text-slate-500'} />
          {busy ? (
            <p className="text-[12px] text-[#707ceb]">Ingesting scan…</p>
          ) : (
            <>
              <p className="text-[13px] text-slate-200">Drop an audit-tool JSON here</p>
              <p className="text-[11px] text-slate-500">or click to browse</p>
            </>
          )}
        </div>
      </div>
      {loading ? (
        <p className="px-4 py-3 text-[11px] text-slate-500">Loading…</p>
      ) : loadError ? (
        <p role="alert" className="px-4 py-3 text-[11px] text-red-400">{loadError}</p>
      ) : scans.length === 0 ? (
        <p className="px-4 py-3 text-[11px] text-slate-600">No scans yet.</p>
      ) : (
        <ul className="divide-y divide-white/5">
          {scans.map((s) => (
            <li key={s.id} className="px-4 py-3 flex items-center justify-between">
              <Link to={`/security/scans/${s.id}`} className="text-sm text-slate-200 hover:text-[#707ceb]">
                {new Date(s.scannedAt).toLocaleDateString('en-ZA')} · risk {s.riskLevel}
              </Link>
              {s.newCount > 0 && (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#5d69dd]/15 text-[#707ceb] border border-[#5d69dd]/30">
                  {s.newCount} new
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </DataPanel>
  );
}
