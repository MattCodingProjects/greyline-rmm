import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../api', () => ({ apiFetch: vi.fn() }));
import { apiFetch } from '../../api';
import { getAttestation, saveAttestation } from './compliance';

describe('compliance client', () => {
  beforeEach(() => vi.clearAllMocks());
  it('getAttestation GETs scoped endpoint', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ companyId: 'co-A' }) });
    await getAttestation('co-A');
    expect((apiFetch as any).mock.calls[0][0]).toBe('/api/security/compliance/attestation?companyId=co-A');
  });
  it('saveAttestation PUTs', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ mfaEnforced: true }) });
    const out = await saveAttestation({ companyId: 'co-A', backupsTested: true, encryptionAtRest: true, mfaEnforced: true, awarenessTraining: true, notes: '' });
    expect(out.mfaEnforced).toBe(true);
    const [url, opts] = (apiFetch as any).mock.calls[0];
    expect(url).toBe('/api/security/compliance/attestation');
    expect(opts.method).toBe('PUT');
  });
  it('throws on non-ok', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: false, status: 500 });
    await expect(getAttestation('co-A')).rejects.toThrow();
  });
});
