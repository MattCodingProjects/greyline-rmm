import { Link } from 'react-router-dom';
import { DataPanel } from '../primitives/DataPanel';
import { listIncidents, type Incident } from '../lib/incidents';
import { useCompanyResource } from '../hooks/useCompanyResource';

const SEV_CHIP: Record<string, string> = { CRITICAL: 'bg-[#ff6369]', WARNING: 'bg-[#f0b150]', INFO: 'bg-slate-500' };

export function CustomerIncidentsPanel({ companyId }: { companyId: string }) {
  const { data: incidents, loading } = useCompanyResource(
    () => listIncidents({ companyId, status: 'open,acknowledged', limit: 20 }),
    [companyId],
    [] as Incident[],
  );

  return (
    <DataPanel title="SOC incidents">
      {loading ? (
        <p className="px-4 py-3 text-[11px] text-slate-500">Loading…</p>
      ) : incidents.length === 0 ? (
        <p className="px-4 py-3 text-[11px] text-slate-600">No open incidents for this client.</p>
      ) : (
        <ul className="divide-y divide-white/5">
          {incidents.map((i) => (
            <li key={i.id}>
              <Link to={`/soc/${i.id}`} className="flex items-center gap-2 px-4 py-2.5 hover:bg-white/[0.03]">
                <span className={`text-[9px] uppercase tracking-[1px] px-1.5 py-0.5 rounded text-white font-semibold ${SEV_CHIP[i.severity]}`}>{i.severity}</span>
                <span className="text-[12px] text-slate-200 truncate">{i.title}</span>
                {i.status === 'acknowledged' && <span className="ml-auto text-[9px] uppercase text-[#707ceb] shrink-0">ack</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </DataPanel>
  );
}
