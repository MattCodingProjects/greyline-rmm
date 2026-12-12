import { apiFetch } from '../../api';
import { json, JSON_HEADERS } from './http';

export type SecurityScanSummary = { id: string; scannedAt: number; riskLevel: string; riskScore: number; newCount: number };
export type SecurityFinding = {
  id: string; fingerprint: string; severity: string; category: string; deviceIp: string | null;
  title: string; message: string; recommendation: string; cveId: string | null; cvss: number | null;
  triageAction: string | null; triageReason: string | null; triageConfidence: number | null;
  status: string; isNew: boolean;
};
export type SecurityScanDetail = {
  id: string; companyId: string; company: string; scannedAt: number; riskScore: number; riskLevel: string;
  deviceCount: number; newCount: number; resolvedCount: number; findings: SecurityFinding[];
};
export type SecurityReport = {
  scanId: string; company: string; scannedAt: number; riskScore: number; riskLevel: string; deviceCount: number;
  counts: { critical: number; warning: number; info: number }; newCount: number; resolvedCount: number;
  findings: Array<{ severity: string; category: string; deviceIp: string | null; title: string; message: string; recommendation: string; status: string; isNew: boolean; triageAction: string | null }>;
};

export async function listScans(companyId: string): Promise<SecurityScanSummary[]> {
  return json(await apiFetch(`/api/security/scans?companyId=${encodeURIComponent(companyId)}`));
}
export async function getScan(id: string): Promise<SecurityScanDetail> {
  return json(await apiFetch(`/api/security/scans/${id}`));
}
export async function getReport(id: string): Promise<SecurityReport> {
  return json(await apiFetch(`/api/security/scans/${id}/report`));
}
export async function ingestScan(companyId: string, report: unknown): Promise<{ scanId: string; total: number; newCount: number; resolvedCount: number }> {
  return json(await apiFetch('/api/security/scans', {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ companyId, report }),
  }));
}
export async function updateFindingStatus(id: string, status: string): Promise<SecurityFinding> {
  return json(await apiFetch(`/api/security/findings/${id}`, {
    method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ status }),
  }));
}
