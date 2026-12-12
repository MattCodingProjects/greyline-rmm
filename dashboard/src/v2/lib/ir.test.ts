import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../api', () => ({ apiFetch: vi.fn() }));
import { apiFetch } from '../../api';
import { listIrTemplates, activateRunbook, getRunbookByIncident, updateRunbookStep, getIrReport } from './ir';

describe('ir lib', () => {
  beforeEach(() => vi.clearAllMocks());
  it('lists templates', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => [{ id: 't1' }] });
    expect(await listIrTemplates()).toEqual([{ id: 't1' }]);
    expect(apiFetch).toHaveBeenCalledWith('/api/security/ir/templates');
  });
  it('activates a runbook with incidentId + templateId', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'rb1' }) });
    await activateRunbook('inc-1', 't1');
    const [url, init] = (apiFetch as any).mock.calls[0];
    expect(url).toBe('/api/security/ir/runbooks');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ incidentId: 'inc-1', templateId: 't1' });
  });
  it('getRunbookByIncident returns null on 404 (no runbook yet)', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: false, status: 404 });
    expect(await getRunbookByIncident('inc-1')).toBeNull();
    (apiFetch as any).mockResolvedValueOnce({ ok: false, status: 500 });
    await expect(getRunbookByIncident('inc-1')).rejects.toThrow('HTTP 500');
  });
  it('updates a step and fetches a report', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'rb1' }) });
    await updateRunbookStep('rb1', 0, 2, 'skipped', 'covered elsewhere');
    expect((apiFetch as any).mock.calls[0][0]).toBe('/api/security/ir/runbooks/rb1/steps/0/2');
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ company: 'Acme' }) });
    expect((await getIrReport('rb1')).company).toBe('Acme');
  });
});
