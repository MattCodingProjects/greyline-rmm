import { apiFetch } from '../../api';
import { json, JSON_HEADERS } from './http';

export type IrStep = { title: string; description: string; status: 'pending' | 'done' | 'skipped'; actor: string | null; at: number | null; note: string | null };
export type IrPhase = { title: string; targetOffsetMinutes: number; completedAt: number | null; steps: IrStep[] };
export type IrTemplate = { id: string; name: string; incidentKindHint: 'generic' | 'ransomware' | 'phishing'; phases: Array<{ title: string; targetOffsetMinutes: number; steps: Array<{ title: string; description: string }> }>; isDefault: boolean; createdAt: number; updatedAt: number };
export type IrRunbook = {
  id: string; incidentId: string; templateId: string; templateName: string;
  activatedBy: string; activatedAt: number; phases: IrPhase[];
  status: 'active' | 'completed'; completedAt: number | null; completedBy: string | null;
  popiaFlag: boolean; recommendations: string;
  narrative: { draft: string | null; approved: string | null; approvedBy: string | null; approvedAt: number | null };
};
export type IrReport = {
  company: string; incident: { id: string; title: string; severity: string };
  detectionAt: number; completedAt: number;
  timeline: Array<{ title: string; targetOffsetMinutes: number; completedAt: number | null; actualOffsetMinutes: number | null; applicable: boolean }>;
  phases: IrPhase[]; narrative: string | null;
  signals: Array<{ kind: string; title: string; severity?: string; occurredAt?: number; missing: boolean }>;
  recommendations: string; popia: { guidance: string } | null; generatedAt: number;
};

export async function listIrTemplates(): Promise<IrTemplate[]> {
  return json(await apiFetch('/api/security/ir/templates'));
}
export async function createIrTemplate(payload: Omit<IrTemplate, 'id' | 'isDefault' | 'createdAt' | 'updatedAt'>): Promise<IrTemplate> {
  return json(await apiFetch('/api/security/ir/templates', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }));
}
export async function updateIrTemplate(id: string, payload: Omit<IrTemplate, 'id' | 'isDefault' | 'createdAt' | 'updatedAt'>): Promise<IrTemplate> {
  return json(await apiFetch(`/api/security/ir/templates/${id}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(payload) }));
}
export async function deleteIrTemplate(id: string): Promise<{ deleted: boolean }> {
  return json(await apiFetch(`/api/security/ir/templates/${id}`, { method: 'DELETE' }));
}
export async function resetIrTemplates(): Promise<IrTemplate[]> {
  return json(await apiFetch('/api/security/ir/templates/reset-defaults', { method: 'POST', headers: JSON_HEADERS, body: '{}' }));
}
export async function activateRunbook(incidentId: string, templateId: string): Promise<IrRunbook> {
  return json(await apiFetch('/api/security/ir/runbooks', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ incidentId, templateId }) }));
}
export async function getRunbookByIncident(incidentId: string): Promise<IrRunbook | null> {
  const res = await apiFetch(`/api/security/ir/runbooks?incidentId=${encodeURIComponent(incidentId)}`);
  if (res.status === 404) return null; // no runbook yet — a normal state
  return json(res);
}
export async function updateRunbookStep(id: string, phaseIdx: number, stepIdx: number, status: 'done' | 'skipped' | 'pending', note?: string): Promise<IrRunbook> {
  return json(await apiFetch(`/api/security/ir/runbooks/${id}/steps/${phaseIdx}/${stepIdx}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ status, note }) }));
}
export async function completeRunbook(id: string): Promise<IrRunbook> {
  return json(await apiFetch(`/api/security/ir/runbooks/${id}/complete`, { method: 'POST', headers: JSON_HEADERS, body: '{}' }));
}
export async function redraftNarrative(id: string): Promise<IrRunbook> {
  return json(await apiFetch(`/api/security/ir/runbooks/${id}/redraft`, { method: 'POST', headers: JSON_HEADERS, body: '{}' }));
}
export async function approveNarrative(id: string, approved: string): Promise<IrRunbook> {
  return json(await apiFetch(`/api/security/ir/runbooks/${id}/narrative`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ approved }) }));
}
export async function updateRunbookMeta(id: string, meta: { popiaFlag?: boolean; recommendations?: string }): Promise<IrRunbook> {
  return json(await apiFetch(`/api/security/ir/runbooks/${id}/meta`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(meta) }));
}
export async function getIrReport(runbookId: string): Promise<IrReport> {
  return json(await apiFetch(`/api/security/ir/runbooks/${runbookId}/report`));
}
