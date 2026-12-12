import { useParams, Link } from 'react-router-dom';
import { SecurityFindingsList } from '../panels/SecurityFindingsList';

export function SecurityScanDetail() {
  const { id = '' } = useParams<{ id: string }>();
  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Scan detail</h1>
        <Link to={`/security/scans/${id}/report`} className="text-[11px] text-[#707ceb] hover:underline">Open report →</Link>
      </div>
      <SecurityFindingsList scanId={id} />
    </div>
  );
}
