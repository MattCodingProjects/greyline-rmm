import { apiFetch } from '../../api';
import { json, JSON_HEADERS } from './http';

export type EmailEvent = {
  id: string; externalId: string; type: string; severity: string; sender: string; recipient: string;
  subject: string; action: string; detectedAt: number; provider: string;
  triageClass: string | null; triageReason: string | null; triageConfidence: number | null; reviewed: boolean;
};
export type EmailDigest = {
  company: string; periodDays: number;
  stats: { total: number; blocked: number; quarantined: number; delivered: number; escalated: number };
  notable: Array<{ externalId: string; type: string; severity: string; sender: string; recipient: string; subject: string; action: string; detectedAt: number; triageClass: string | null; triageReason: string | null; reviewed: boolean }>;
};

export async function listEmailEvents(companyId: string): Promise<EmailEvent[]> {
  return json(await apiFetch(`/api/security/email/events?companyId=${encodeURIComponent(companyId)}`));
}
export async function getEmailDigest(companyId: string, days = 30): Promise<EmailDigest> {
  return json(await apiFetch(`/api/security/email/digest?companyId=${encodeURIComponent(companyId)}&days=${days}`));
}
export async function ingestEmailPayload(companyId: string, payload: unknown): Promise<{ total: number; blocked: number; quarantined: number; delivered: number; escalated: number }> {
  return json(await apiFetch('/api/security/email/ingest', {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ companyId, payload }),
  }));
}
export async function markEmailEventReviewed(id: string): Promise<EmailEvent> {
  return json(await apiFetch(`/api/security/email/events/${id}/reviewed`, { method: 'PATCH', headers: JSON_HEADERS, body: '{}' }));
}
