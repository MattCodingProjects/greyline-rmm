import { apiFetch } from '../../api';
import { json, JSON_HEADERS } from './http';

export type Attestation = {
  companyId: string; backupsTested: boolean; encryptionAtRest: boolean; mfaEnforced: boolean;
  awarenessTraining: boolean; notes: string; attestedBy: string | null; attestedAt: number | null;
};
export type PopiaControl = { area: string; popiaBasis: string; source: string; status: string; evidence: string; recommendation: string };
export type PopiaReport = {
  company: string; generatedAt: number; posture: string;
  tally: { met: number; partial: number; gap: number }; controls: PopiaControl[]; attestedBy: string | null; attestedAt: number | null;
};

export async function getAttestation(companyId: string): Promise<Attestation> {
  return json(await apiFetch(`/api/security/compliance/attestation?companyId=${encodeURIComponent(companyId)}`));
}
export async function saveAttestation(body: { companyId: string; backupsTested: boolean; encryptionAtRest: boolean; mfaEnforced: boolean; awarenessTraining: boolean; notes: string }): Promise<Attestation> {
  return json(await apiFetch('/api/security/compliance/attestation', {
    method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(body),
  }));
}
export async function getPopiaReport(companyId: string): Promise<PopiaReport> {
  return json(await apiFetch(`/api/security/compliance/popia?companyId=${encodeURIComponent(companyId)}`));
}
