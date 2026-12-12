import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../api', () => ({ apiFetch: vi.fn() }));
import { apiFetch } from '../../api';
import { listScans, updateFindingStatus } from './securityFindings';

describe('securityFindings client', () => {
  beforeEach(() => vi.clearAllMocks());
  it('listScans GETs the scoped endpoint', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => [{ id: 's1' }] });
    const out = await listScans('co-A');
    expect(out).toEqual([{ id: 's1' }]);
    expect((apiFetch as any).mock.calls[0][0]).toBe('/api/security/scans?companyId=co-A');
  });
  it('updateFindingStatus PATCHes', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'f1', status: 'resolved' }) });
    const out = await updateFindingStatus('f1', 'resolved');
    expect(out.status).toBe('resolved');
    const [url, opts] = (apiFetch as any).mock.calls[0];
    expect(url).toBe('/api/security/findings/f1');
    expect(opts.method).toBe('PATCH');
  });
  it('throws on non-ok', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: false, status: 500 });
    await expect(listScans('co-A')).rejects.toThrow();
  });
});
