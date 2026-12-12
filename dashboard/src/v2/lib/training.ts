import { apiFetch } from '../../api';
import { json, JSON_HEADERS } from './http';

export type TrainingSection = { heading: string; body: string };
export type TrainingModule = { id: string; slug: string; title: string; summary: string; sections: TrainingSection[]; isDefault: boolean; createdAt: number; updatedAt: number };
export type Narrative = { overview: string; moduleIntros: Record<string, string> };
export type TrainingPack = {
  id: string; createdBy: string; createdAt: number; updatedAt: number;
  modules: Array<{ slug: string; title: string; summary: string; sections: TrainingSection[] }>;
  signalSnapshot: {
    periodDays: number; generatedAt: number;
    emailThreats: { total: number; delivered: number; blocked: number; quarantined: number; byType: Record<string, number> };
    vulnFindings: { open: number; bySeverity: Record<string, number>; scannedAt: number | null };
    edrAlerts: { total: number; active: number; bySeverity: Record<string, number> };
    incidents: { opened: number; critical: number };
  };
  narrative: { draft: Narrative | null; approved: Narrative | null; approvedBy: string | null; approvedAt: number | null };
  redrafted?: boolean;
};
export type TrainingSession = { id: string; packId: string | null; deliveredAt: number; topics: string[]; audienceCount: number; deliveredBy: string; notes: string; createdAt: number };
export type TrainingPackDoc = {
  company: string; createdAt: number; approvedAt: number; generatedAt: number;
  snapshot: TrainingPack['signalSnapshot'];
  overview: string | null;
  modules: Array<{ slug: string; title: string; summary: string; sections: TrainingSection[]; intro: string | null }>;
  sessions: Array<{ deliveredAt: number; topics: string[]; audienceCount: number; deliveredBy: string }>;
};

export async function listTrainingModules(): Promise<TrainingModule[]> {
  return json(await apiFetch('/api/security/training/modules'));
}
export async function createTrainingModule(payload: Omit<TrainingModule, 'id' | 'isDefault' | 'createdAt' | 'updatedAt'>): Promise<TrainingModule> {
  return json(await apiFetch('/api/security/training/modules', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }));
}
export async function updateTrainingModule(id: string, payload: Omit<TrainingModule, 'id' | 'isDefault' | 'createdAt' | 'updatedAt'>): Promise<TrainingModule> {
  return json(await apiFetch(`/api/security/training/modules/${id}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(payload) }));
}
export async function deleteTrainingModule(id: string): Promise<{ deleted: boolean }> {
  return json(await apiFetch(`/api/security/training/modules/${id}`, { method: 'DELETE' }));
}
export async function resetTrainingModules(): Promise<TrainingModule[]> {
  return json(await apiFetch('/api/security/training/modules/reset-defaults', { method: 'POST', headers: JSON_HEADERS, body: '{}' }));
}
export async function createTrainingPack(companyId: string, moduleIds: string[]): Promise<TrainingPack> {
  return json(await apiFetch('/api/security/training/packs', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ companyId, moduleIds }) }));
}
export async function listTrainingPacks(companyId: string): Promise<TrainingPack[]> {
  return json(await apiFetch(`/api/security/training/packs?companyId=${encodeURIComponent(companyId)}`));
}
export async function getTrainingPack(id: string): Promise<TrainingPack> {
  return json(await apiFetch(`/api/security/training/packs/${id}`));
}
export async function redraftPack(id: string): Promise<TrainingPack> {
  return json(await apiFetch(`/api/security/training/packs/${id}/redraft`, { method: 'POST', headers: JSON_HEADERS, body: '{}' }));
}
export async function approvePackNarrative(id: string, narrative: Narrative): Promise<TrainingPack> {
  return json(await apiFetch(`/api/security/training/packs/${id}/narrative`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(narrative) }));
}
export async function getTrainingPackDoc(id: string): Promise<TrainingPackDoc> {
  return json(await apiFetch(`/api/security/training/packs/${id}/report`));
}
export async function recordTrainingSession(payload: { companyId: string; deliveredAt: number; topics: string[]; audienceCount: number; notes: string; packId: string | null }): Promise<TrainingSession> {
  return json(await apiFetch('/api/security/training/sessions', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(payload) }));
}
export async function listTrainingSessions(companyId: string): Promise<TrainingSession[]> {
  return json(await apiFetch(`/api/security/training/sessions?companyId=${encodeURIComponent(companyId)}`));
}
export async function deleteTrainingSession(id: string): Promise<{ deleted: boolean }> {
  return json(await apiFetch(`/api/security/training/sessions/${id}`, { method: 'DELETE' }));
}
