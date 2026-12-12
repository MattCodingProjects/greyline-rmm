import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DataPanel } from '../primitives/DataPanel';
import {
  getScanConfig,
  updateScanProfile,
  scanNow as dispatchScanNow,
  type ScanProfile,
  type DiscoveredSubnet,
  type LastScan,
} from '../lib/scanning';

const DEFAULT_PROFILE: ScanProfile = {
  enabled: false,
  approvedRanges: [],
  schedule: { cadence: 'off', hour: 2 },
  intensity: 'light',
};

export function ScanControlPanel({ companyId }: { companyId: string }) {
  const [profile, setProfile] = useState<ScanProfile>(DEFAULT_PROFILE);
  const [discoveredSubnets, setDiscoveredSubnets] = useState<DiscoveredSubnet[]>([]);
  const [lastScan, setLastScan] = useState<LastScan>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);

  function refresh() {
    getScanConfig(companyId)
      .then((cfg) => {
        if (!mountedRef.current) return;
        setProfile(cfg.profile);
        setDiscoveredSubnets(cfg.discoveredSubnets);
        setLastScan(cfg.lastScan);
        setChecked(new Set(cfg.profile.approvedRanges));
        setLoading(false);
      })
      .catch(() => {
        if (mountedRef.current) {
          setLoadError('Could not load scan configuration');
          setLoading(false);
        }
      });
  }
  useEffect(() => {
    mountedRef.current = true;
    refresh();
    return () => {
      mountedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);

  async function applyPatch(patch: Partial<ScanProfile>, successMsg: string) {
    setBusy(true);
    try {
      const updated = await updateScanProfile(companyId, patch);
      if (mountedRef.current) setProfile(updated);
      toast.success(successMsg);
    } catch (err) {
      toast.error(`Update failed: ${(err as Error).message}`);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  function toggleCidr(cidr: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(cidr)) next.delete(cidr);
      else next.add(cidr);
      return next;
    });
  }

  function approveScope() {
    applyPatch({ approvedRanges: Array.from(checked) }, 'Scope approved');
  }

  function toggleEnabled() {
    applyPatch({ enabled: !profile.enabled }, profile.enabled ? 'Scanning disabled' : 'Scanning enabled');
  }

  function changeCadence(cadence: ScanProfile['schedule']['cadence']) {
    applyPatch({ schedule: { cadence, hour: profile.schedule.hour } }, 'Schedule updated');
  }

  function changeHour(hour: number) {
    applyPatch({ schedule: { cadence: profile.schedule.cadence, hour } }, 'Schedule updated');
  }

  function changeIntensity(intensity: ScanProfile['intensity']) {
    applyPatch({ intensity }, 'Intensity updated');
  }

  async function runScanNow() {
    const target = profile.approvedRanges[0];
    if (!target || busy) return;
    setBusy(true);
    try {
      const r = await dispatchScanNow(companyId, target);
      toast.success(`Scan dispatched to ${r.agents} agent${r.agents === 1 ? '' : 's'}`);
    } catch (err) {
      toast.error(`Scan failed: ${(err as Error).message}`);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  if (loading) {
    return (
      <DataPanel title="Network scanning">
        <p className="px-4 py-3 text-[11px] text-slate-500">Loading…</p>
      </DataPanel>
    );
  }

  if (loadError) {
    return (
      <DataPanel title="Network scanning">
        <p role="alert" className="px-4 py-3 text-[11px] text-red-400">{loadError}</p>
      </DataPanel>
    );
  }

  return (
    <DataPanel title="Network scanning">
      <div className="px-4 py-3 border-b border-white/5">
        <label className="flex items-center gap-2 text-[12px] text-slate-300">
          <input type="checkbox" checked={profile.enabled} disabled={busy} onChange={toggleEnabled} />
          Enable network scanning
        </label>
      </div>

      <div className="px-4 py-3 border-b border-white/5">
        <p className="text-[10px] uppercase tracking-[1.5px] text-slate-500 mb-2">Discovered subnets</p>
        {discoveredSubnets.length === 0 ? (
          <p className="text-[11px] text-slate-600">No subnets discovered yet.</p>
        ) : (
          <ul className="space-y-1.5">
            {discoveredSubnets.map((s) => (
              <li key={s.cidr}>
                <label className="flex items-center gap-2 text-[12px] text-slate-300">
                  <input type="checkbox" checked={checked.has(s.cidr)} onChange={() => toggleCidr(s.cidr)} />
                  <span>
                    {s.cidr} <span className="text-slate-500">({s.ifaceName} · {s.ipCount} hosts)</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <button
          onClick={approveScope}
          disabled={busy}
          className="mt-3 text-[10px] px-2 py-1 rounded border border-white/10 text-slate-300 hover:border-white/25 disabled:opacity-40"
        >
          Approve scope
        </button>
      </div>

      <div className="px-4 py-3 border-b border-white/5">
        <p className="text-[10px] uppercase tracking-[1.5px] text-slate-500 mb-2">Approved ranges</p>
        {profile.approvedRanges.length === 0 ? (
          <p className="text-[11px] text-slate-600">No approved ranges.</p>
        ) : (
          <ul className="text-[12px] text-slate-300 space-y-0.5">
            {profile.approvedRanges.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="px-4 py-3 border-b border-white/5 flex items-center gap-4 flex-wrap">
        <label className="flex items-center gap-2 text-[11px] text-slate-400">
          Cadence
          <select
            value={profile.schedule.cadence}
            disabled={busy}
            onChange={(e) => changeCadence(e.target.value as ScanProfile['schedule']['cadence'])}
            className="bg-transparent border border-white/10 rounded px-1.5 py-0.5 text-slate-200"
          >
            <option value="off">off</option>
            <option value="daily">daily</option>
            <option value="weekly">weekly</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-[11px] text-slate-400">
          Hour
          <input
            type="number"
            min={0}
            max={23}
            value={profile.schedule.hour}
            disabled={busy}
            onChange={(e) => changeHour(Number(e.target.value))}
            className="w-14 bg-transparent border border-white/10 rounded px-1.5 py-0.5 text-slate-200"
          />
        </label>
        <label className="flex items-center gap-2 text-[11px] text-slate-400">
          Intensity
          <select
            value={profile.intensity}
            disabled={busy}
            onChange={(e) => changeIntensity(e.target.value as ScanProfile['intensity'])}
            className="bg-transparent border border-white/10 rounded px-1.5 py-0.5 text-slate-200"
          >
            <option value="light">light</option>
            <option value="standard">standard</option>
          </select>
        </label>
      </div>

      <div className="px-4 py-3 flex items-center justify-between gap-3">
        <p className="text-[11px] text-slate-500">
          {lastScan
            ? `Last scan: ${lastScan.status} · ${lastScan.detail} · ${new Date(lastScan.at).toLocaleString('en-ZA')}`
            : 'No scans yet.'}
        </p>
        <button
          onClick={runScanNow}
          disabled={busy || !profile.enabled || profile.approvedRanges.length === 0}
          title={
            !profile.enabled
              ? 'Enable network scanning first'
              : profile.approvedRanges.length === 0
                ? 'Approve a scope first'
                : undefined
          }
          className="text-[10px] px-2 py-1 rounded border border-white/10 text-slate-300 hover:border-white/25 disabled:opacity-40 disabled:pointer-events-none"
        >
          Scan now
        </button>
      </div>
    </DataPanel>
  );
}
