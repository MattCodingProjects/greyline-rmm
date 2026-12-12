import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import socket from '../../socket';
import { DataPanel } from '../primitives/DataPanel';
import { listIncidents, type Incident } from '../lib/incidents';
import { SEV_COLOR } from '../lib/severity';

const SEV_CHIP: Record<string, string> = { CRITICAL: 'bg-[#ff6369]', WARNING: 'bg-[#f0b150]', INFO: 'bg-slate-500' };
const KIND_ICON: Record<string, string> = { endpoint_alert: '🖥', email_threat: '✉', vuln_finding: '⚠', edr_alert: '🛡' };

function age(ms: number): string {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${Math.round(m / 60)}h`;
  return `${Math.round(m / 1440)}d`;
}

export function SocQueueView() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [statusFilter, setStatusFilter] = useState('open,acknowledged');
  const [companyFilter, setCompanyFilter] = useState('');
  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  const socketRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function refresh(status = statusFilter) {
    const seq = ++reqSeqRef.current;
    listIncidents({ status, limit: 200 })
      .then((rows) => { if (mountedRef.current && seq === reqSeqRef.current) { setIncidents(rows); setLoading(false); setLoadError(''); } })
      .catch(() => { if (mountedRef.current && seq === reqSeqRef.current) { setLoadError('Could not load incidents'); setLoading(false); } });
  }

  useEffect(() => {
    mountedRef.current = true;
    refresh();
    // Coalesce socket bursts: an ingest can fire dozens of incident events in a
    // second, and each would otherwise trigger a full list refetch.
    const onIncident = () => {
      if (socketRefreshTimer.current) clearTimeout(socketRefreshTimer.current);
      socketRefreshTimer.current = setTimeout(() => refresh(), 400);
    };
    socket.on('incident_new', onIncident);
    socket.on('incident_updated', onIncident);
    return () => {
      mountedRef.current = false;
      if (socketRefreshTimer.current) clearTimeout(socketRefreshTimer.current);
      socket.off('incident_new', onIncident);
      socket.off('incident_updated', onIncident);
    };
  }, [statusFilter]);

  const companies = useMemo(() => [...new Set(incidents.map((i) => i.companyName))].sort(), [incidents]);
  const visible = companyFilter ? incidents.filter((i) => i.companyName === companyFilter) : incidents;
  const crit = visible.filter((i) => i.severity === 'CRITICAL').length;
  const warn = visible.filter((i) => i.severity === 'WARNING').length;
  const companyCount = new Set(visible.map((i) => i.companyId)).size;

  return (
    <div className="space-y-4 max-w-6xl mx-auto">
      <div className="flex items-center gap-4 flex-wrap">
        <h1 className="text-lg text-slate-100 font-semibold">SOC — what needs attention</h1>
        <span className="text-[12px] text-[#ff6369]">{crit} CRITICAL</span>
        <span className="text-[12px] text-[#f0b150]">{warn} WARNING</span>
        <span className="text-[12px] text-slate-500">across {companyCount} client{companyCount === 1 ? '' : 's'}</span>
        <select value={statusFilter} onChange={(e) => { setLoading(true); setStatusFilter(e.target.value); }}
          className="ml-auto bg-black/40 border border-white/10 rounded text-[11px] text-slate-300 px-2 py-1">
          <option value="open,acknowledged">Open + acknowledged</option>
          <option value="open">Open only</option>
          <option value="resolved">Resolved</option>
        </select>
        <select value={companyFilter} onChange={(e) => setCompanyFilter(e.target.value)}
          className="bg-black/40 border border-white/10 rounded text-[11px] text-slate-300 px-2 py-1">
          <option value="">All companies</option>
          {companies.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      <DataPanel title="Incident queue">
        {loading ? (
          <p className="px-4 py-3 text-[11px] text-slate-500">Loading…</p>
        ) : loadError ? (
          <p role="alert" className="px-4 py-3 text-[11px] text-red-400">{loadError}</p>
        ) : visible.length === 0 ? (
          <p className="px-4 py-6 text-[12px] text-slate-500">No open incidents. The brain is watching.</p>
        ) : (
          <ul className="divide-y divide-white/5">
            {visible.map((i) => (
              <li key={i.id}>
                <Link to={`/soc/${i.id}`} className="block px-4 py-3 hover:bg-white/[0.03]">
                  <div className="flex items-center gap-3">
                    <span className={`text-[9px] uppercase tracking-[1px] px-1.5 py-0.5 rounded text-white font-semibold ${SEV_CHIP[i.severity]}`}>{i.severity}</span>
                    <span className="text-[11px] text-slate-400 shrink-0">{i.companyName}</span>
                    <span className="text-sm text-slate-200 truncate">{i.title}</span>
                    <span className="ml-auto flex items-center gap-2 shrink-0">
                      {(Object.entries(i.signalCounts) as Array<[string, number]>).filter(([, n]) => n > 0).map(([k, n]) => (
                        <span key={k} className="text-[10px] text-slate-500">{KIND_ICON[k]} {n}</span>
                      ))}
                      <span className="text-[10px] text-slate-600">{age(i.lastSignalAt)}</span>
                      {i.status === 'acknowledged' && <span className="text-[9px] uppercase text-[#707ceb]">ack</span>}
                    </span>
                  </div>
                  <p className={`mt-1 text-[11px] truncate ${i.assessmentState === 'done' ? 'text-slate-500' : SEV_COLOR.INFO}`}>
                    {i.assessmentState === 'done' && i.assessment ? i.assessment.summary : 'AI assessment unavailable — needs human review'}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </DataPanel>
    </div>
  );
}
