import { apiFetch } from '../../api';
import { json, JSON_HEADERS } from './http';

export type EdrAlert = {
  id: string; externalId: string; title: string; category: string;
  severity: string; vendorSeverity: string; status: string;
  deviceName: string; deviceIp: string; user: string;
  detectedAt: number; provider: string;
  triageClass: string | null; triageReason: string | null; triageConfidence: number | null;
  reviewed: boolean;
};

export async function listEdrAlerts(companyId: string): Promise<EdrAlert[]> {
  return json(await apiFetch(`/api/security/edr/alerts?companyId=${encodeURIComponent(companyId)}`));
}
export async function ingestEdrPayload(companyId: string, payload: unknown): Promise<{ total: number; active: number; resolvedOnUpload: number; escalated: number; resynced: number; reactivated: number }> {
  return json(await apiFetch('/api/security/edr/ingest', {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ companyId, payload }),
  }));
}
export async function markEdrAlertReviewed(id: string): Promise<EdrAlert> {
  return json(await apiFetch(`/api/security/edr/alerts/${id}/reviewed`, { method: 'PATCH', headers: JSON_HEADERS, body: '{}' }));
}
