import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../api', () => ({ apiFetch: vi.fn() }));
import { apiFetch } from '../../api';
import { listEmailEvents, markEmailEventReviewed } from './emailSecurity';

describe('emailSecurity client', () => {
  beforeEach(() => vi.clearAllMocks());
  it('listEmailEvents GETs the scoped endpoint', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => [{ id: 'e1' }] });
    await listEmailEvents('co-A');
    expect((apiFetch as any).mock.calls[0][0]).toBe('/api/security/email/events?companyId=co-A');
  });
  it('markEmailEventReviewed PATCHes', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'e1', reviewed: true }) });
    const out = await markEmailEventReviewed('e1');
    expect(out.reviewed).toBe(true);
    const [url, opts] = (apiFetch as any).mock.calls[0];
    expect(url).toBe('/api/security/email/events/e1/reviewed');
    expect(opts.method).toBe('PATCH');
  });
  it('throws on non-ok', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: false, status: 500 });
    await expect(listEmailEvents('co-A')).rejects.toThrow();
  });
});
