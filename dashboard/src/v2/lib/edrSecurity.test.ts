import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../api', () => ({ apiFetch: vi.fn() }));
import { apiFetch } from '../../api';
import { listEdrAlerts, ingestEdrPayload, markEdrAlertReviewed } from './edrSecurity';

describe('edrSecurity lib', () => {
  beforeEach(() => vi.clearAllMocks());
  it('lists alerts for a company', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => [{ id: 'a1' }] });
    const rows = await listEdrAlerts('co-1');
    expect((apiFetch as any).mock.calls[0][0]).toBe('/api/security/edr/alerts?companyId=co-1');
    expect(rows).toEqual([{ id: 'a1' }]);
  });
  it('posts an ingest payload', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ total: 5, active: 4, resolvedOnUpload: 1, escalated: 2 }) });
    const r = await ingestEdrPayload('co-1', { provider: 'defender', alerts: [] });
    expect(r.total).toBe(5);
    const [url, init] = (apiFetch as any).mock.calls[0];
    expect(url).toBe('/api/security/edr/ingest');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ companyId: 'co-1', payload: { provider: 'defender', alerts: [] } });
  });
  it('marks reviewed and throws on a non-ok response', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'a1', reviewed: true }) });
    expect((await markEdrAlertReviewed('a1')).reviewed).toBe(true);
    (apiFetch as any).mockResolvedValueOnce({ ok: false, status: 404 });
    await expect(listEdrAlerts('co-1')).rejects.toThrow('HTTP 404');
  });
});
