import { apiFetch } from '../../api';
import { json, JSON_HEADERS } from './http';

export type IncidentSignalRef = { kind: 'endpoint_alert' | 'email_threat' | 'vuln_finding' | 'edr_alert'; refId: string | number; addedAt: number };
export type Incident = {
  id: string; companyId: string; companyName: string;
  status: 'open' | 'acknowledged' | 'resolved';
  severity: 'CRITICAL' | 'WARNING' | 'INFO'; title: string;
  signalRefs: IncidentSignalRef[];
  signalCounts: { endpoint_alert: number; email_threat: number; vuln_finding: number; edr_alert: number };
  correlationKeys: string[];
  firstSignalAt: number; lastSignalAt: number; createdAt: number; updatedAt: number;
  acknowledgedBy: string | null; acknowledgedAt: number | null;
  resolvedBy: string | null; resolvedAt: number | null; resolutionNote: string | null;
  relatedIncidentId: string | null; notifiedAt: number | null; escalationNotifiedAt: number | null;
  assessmentState: 'pending' | 'done' | 'failed';
  assessment: { summary: string; recommendedAction: string; confidence: number; model: string; assessedAt: number } | null;
};
export type IncidentSignal = { kind: string; refId: string | number; addedAt: number; missing: boolean; severity?: string; title: string; detail?: string; occurredAt?: number; link?: string };
export type IncidentDetail = Incident & { signals: IncidentSignal[]; related: { id: string; title: string; status: string } | null };

export async function listIncidents(opts: { status?: string; companyId?: string; limit?: number } = {}): Promise<Incident[]> {
  const q = new URLSearchParams();
  if (opts.status) q.set('status', opts.status);
  if (opts.companyId) q.set('companyId', opts.companyId);
  if (opts.limit) q.set('limit', String(opts.limit));
  const qs = q.toString();
  return json(await apiFetch(`/api/security/incidents${qs ? `?${qs}` : ''}`));
}

export async function getIncident(id: string): Promise<IncidentDetail> {
  return json(await apiFetch(`/api/security/incidents/${encodeURIComponent(id)}`));
}

export async function updateIncidentStatus(id: string, status: 'acknowledged' | 'resolved', note?: string): Promise<Incident> {
  return json(await apiFetch(`/api/security/incidents/${encodeURIComponent(id)}/status`, {
    method: 'PATCH', headers: JSON_HEADERS,
    body: JSON.stringify(note !== undefined ? { status, note } : { status }),
  }));
}
