import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../api', () => ({ apiFetch: vi.fn() }));
import { apiFetch } from '../../api';
import { listTrainingModules, createTrainingPack, approvePackNarrative, recordTrainingSession, getTrainingPackDoc } from './training';

describe('training lib', () => {
  beforeEach(() => vi.clearAllMocks());
  it('lists modules', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => [{ id: 'm1' }] });
    expect(await listTrainingModules()).toEqual([{ id: 'm1' }]);
    expect(apiFetch).toHaveBeenCalledWith('/api/security/training/modules');
  });
  it('creates a pack with companyId + moduleIds', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'p1' }) });
    await createTrainingPack('co-1', ['m1', 'm2']);
    const [url, init] = (apiFetch as any).mock.calls[0];
    expect(url).toBe('/api/security/training/packs');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ companyId: 'co-1', moduleIds: ['m1', 'm2'] });
  });
  it('approves a narrative and records a session', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'p1' }) });
    await approvePackNarrative('p1', { overview: 'O', moduleIntros: { a: 'I' } });
    expect((apiFetch as any).mock.calls[0][0]).toBe('/api/security/training/packs/p1/narrative');
    (apiFetch as any).mockResolvedValueOnce({ ok: true, json: async () => ({ id: 's1' }) });
    await recordTrainingSession({ companyId: 'co-1', deliveredAt: 123, topics: ['t'], audienceCount: 5, notes: '', packId: null });
    expect((apiFetch as any).mock.calls[1][0]).toBe('/api/security/training/sessions');
  });
  it('propagates HTTP errors', async () => {
    (apiFetch as any).mockResolvedValueOnce({ ok: false, status: 409 });
    await expect(getTrainingPackDoc('p1')).rejects.toThrow('HTTP 409');
  });
});
