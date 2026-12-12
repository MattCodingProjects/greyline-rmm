import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../api', () => ({ apiFetch: vi.fn() }));
import { apiFetch } from '../../api';
import { getScanConfig, updateScanProfile, scanNow } from './scanning';

describe('scanning client', () => {
  beforeEach(() => vi.clearAllMocks());

  it('getScanConfig GETs the profile endpoint with companyId', async () => {
    (apiFetch as any).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        profile: {
          enabled: true,
          approvedRanges: ['10.0.0.0/8'],
          schedule: { cadence: 'daily', hour: 2 },
          intensity: 'standard',
        },
        discoveredSubnets: [],
        lastScan: null,
      }),
    });
    const result = await getScanConfig('co-123');
    expect((apiFetch as any).mock.calls[0][0]).toBe(
      '/api/security/scanning/profile?companyId=co-123'
    );
    expect(result.profile.enabled).toBe(true);
  });

  it('getScanConfig encodes companyId', async () => {
    (apiFetch as any).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        profile: {
          enabled: false,
          approvedRanges: [],
          schedule: { cadence: 'off', hour: 0 },
          intensity: 'light',
        },
        discoveredSubnets: [],
        lastScan: null,
      }),
    });
    await getScanConfig('co/special+chars');
    expect((apiFetch as any).mock.calls[0][0]).toBe(
      '/api/security/scanning/profile?companyId=co%2Fspecial%2Bchars'
    );
  });

  it('updateScanProfile PATCHes with companyId and patch in body', async () => {
    (apiFetch as any).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        enabled: true,
        approvedRanges: ['10.0.0.0/8', '192.168.0.0/16'],
        schedule: { cadence: 'weekly', hour: 3 },
        intensity: 'standard',
      }),
    });
    const patch = { approvedRanges: ['10.0.0.0/8', '192.168.0.0/16'] };
    await updateScanProfile('co-123', patch);
    const [url, opts] = (apiFetch as any).mock.calls[0];
    expect(url).toBe('/api/security/scanning/profile');
    expect(opts.method).toBe('PATCH');
    expect(opts.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(opts.body)).toEqual({ companyId: 'co-123', patch });
  });

  it('scanNow POSTs with companyId and target', async () => {
    (apiFetch as any).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ dispatched: true, agents: 3 }),
    });
    const result = await scanNow('co-123', '10.0.0.0/24');
    const [url, opts] = (apiFetch as any).mock.calls[0];
    expect(url).toBe('/api/security/scanning/scan-now');
    expect(opts.method).toBe('POST');
    expect(opts.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(opts.body)).toEqual({ companyId: 'co-123', target: '10.0.0.0/24' });
    expect(result.dispatched).toBe(true);
    expect(result.agents).toBe(3);
  });

  it('scanNow handles 422 out_of_scope error', async () => {
    (apiFetch as any).mockResolvedValueOnce({
      ok: false,
      status: 422,
    });
    await expect(scanNow('co-123', 'out-of-range')).rejects.toThrow('HTTP 422');
  });

  it('getScanConfig throws on non-ok', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: false, status: 500 });
    await expect(getScanConfig('co-123')).rejects.toThrow('HTTP 500');
  });

  it('updateScanProfile throws on non-ok', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: false, status: 403 });
    await expect(updateScanProfile('co-123', {})).rejects.toThrow('HTTP 403');
  });
});
