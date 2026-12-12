import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../api', () => ({ apiFetch: vi.fn() }));
import { apiFetch } from '../../api';
import { listIncidents, getIncident, updateIncidentStatus } from './incidents';

describe('incidents client', () => {
  beforeEach(() => vi.clearAllMocks());
  it('listIncidents GETs with query params', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => [] });
    await listIncidents({ status: 'open', companyId: 'co-A', limit: 50 });
    expect((apiFetch as any).mock.calls[0][0]).toBe('/api/security/incidents?status=open&companyId=co-A&limit=50');
  });
  it('listIncidents with no opts hits the bare endpoint', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => [] });
    await listIncidents();
    expect((apiFetch as any).mock.calls[0][0]).toBe('/api/security/incidents');
  });
  it('getIncident GETs the detail', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'i1', signals: [] }) });
    const out = await getIncident('i1');
    expect(out.id).toBe('i1');
    expect((apiFetch as any).mock.calls[0][0]).toBe('/api/security/incidents/i1');
  });
  it('updateIncidentStatus PATCHes with note', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'i1', status: 'resolved' }) });
    await updateIncidentStatus('i1', 'resolved', 'done');
    const [url, opts] = (apiFetch as any).mock.calls[0];
    expect(url).toBe('/api/security/incidents/i1/status');
    expect(opts.method).toBe('PATCH');
    expect(JSON.parse(opts.body)).toEqual({ status: 'resolved', note: 'done' });
  });
  it('throws on non-ok', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: false, status: 409 });
    await expect(updateIncidentStatus('i1', 'resolved')).rejects.toThrow('HTTP 409');
  });
});
