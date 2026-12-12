import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import { getAttestation, saveAttestation, type Attestation } from '../lib/compliance';
import { useCompanyResource } from '../hooks/useCompanyResource';

const FIELDS: Array<{ key: keyof Attestation; label: string }> = [
  { key: 'backupsTested', label: 'Backups configured & tested' },
  { key: 'encryptionAtRest', label: 'Encryption at rest enabled' },
  { key: 'mfaEnforced', label: 'Multi-factor authentication enforced' },
  { key: 'awarenessTraining', label: 'Security-awareness training done' },
];

export function ComplianceAttestationPanel({ companyId }: { companyId: string }) {
  const { data: att, setData: setAtt, loading } =
    useCompanyResource<Attestation | null>(() => getAttestation(companyId), [companyId], null);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  function toggle(key: keyof Attestation) {
    setAtt((prev) => prev ? { ...prev, [key]: !prev[key] } : prev);
  }

  async function save() {
    if (!att) return;
    setBusy(true);
    try {
      const saved = await saveAttestation({
        companyId, backupsTested: att.backupsTested, encryptionAtRest: att.encryptionAtRest,
        mfaEnforced: att.mfaEnforced, awarenessTraining: att.awarenessTraining, notes: att.notes || '',
      });
      if (mountedRef.current) setAtt(saved);
      toast.success('Attestation saved');
    } catch (e) {
      toast.error(`Save failed: ${(e as Error).message}`);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  return (
    <DataPanel title="POPIA compliance">
      <div className="px-4 py-3 flex items-center justify-between border-b border-white/5">
        <span className="text-[11px] text-slate-400">Operator attestation for non-scannable controls</span>
        <Link to={`/security/compliance/popia/${companyId}`} className="text-[10px] text-[#707ceb] hover:underline">Open POPIA report →</Link>
      </div>
      {loading || !att ? (
        <p className="px-4 py-3 text-[11px] text-slate-500">Loading…</p>
      ) : (
        <div className="px-4 py-3 space-y-2">
          {FIELDS.map((f) => (
            <label key={f.key} className="flex items-center gap-2 text-[12px] text-slate-200">
              <input type="checkbox" aria-label={f.label} checked={!!att[f.key]} onChange={() => toggle(f.key)} />
              {f.label}
            </label>
          ))}
          <textarea
            value={att.notes || ''}
            onChange={(e) => setAtt((prev) => prev ? { ...prev, notes: e.target.value } : prev)}
            placeholder="Notes (e.g. last restore test date)"
            className="w-full mt-1 text-[11px] bg-transparent border border-white/10 rounded p-2 text-slate-300"
            rows={2}
          />
          <div className="flex items-center justify-between pt-1">
            <span className="text-[10px] text-slate-500">{att.attestedBy ? `Last attested by ${att.attestedBy}` : 'Not yet attested'}</span>
            <button onClick={save} disabled={busy} className="text-[11px] px-3 py-1 rounded border border-[#5d69dd] text-[#707ceb] hover:bg-[#5d69dd]/10">
              {busy ? 'Saving…' : 'Save attestation'}
            </button>
          </div>
        </div>
      )}
    </DataPanel>
  );
}
