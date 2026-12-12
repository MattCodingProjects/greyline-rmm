import { apiFetch } from '../../api';
import { json, JSON_HEADERS } from './http';

export type ScanProfile = {
  enabled: boolean;
  approvedRanges: string[];
  schedule: { cadence: 'off' | 'daily' | 'weekly'; hour: number };
  intensity: 'light' | 'standard';
};

export type DiscoveredSubnet = {
  clientId: string;
  cidr: string;
  ifaceName: string;
  ifaceDesc: string;
  ipCount: number;
  reportedAt: number;
};

export type LastScan = {
  clientId: string;
  status: string;
  detail: string;
  at: number;
} | null;

export type ScanConfig = {
  profile: ScanProfile;
  discoveredSubnets: DiscoveredSubnet[];
  lastScan: LastScan;
};

export async function getScanConfig(companyId: string): Promise<ScanConfig> {
  return json(
    await apiFetch(
      `/api/security/scanning/profile?companyId=${encodeURIComponent(companyId)}`
    )
  );
}

export async function updateScanProfile(
  companyId: string,
  patch: Partial<ScanProfile>
): Promise<ScanProfile> {
  return json(
    await apiFetch('/api/security/scanning/profile', {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify({ companyId, patch }),
    })
  );
}

export async function scanNow(
  companyId: string,
  target: string
): Promise<{ dispatched: boolean; agents: number }> {
  return json(
    await apiFetch('/api/security/scanning/scan-now', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ companyId, target }),
    })
  );
}
