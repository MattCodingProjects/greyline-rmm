import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireServerSignalWebhook } from '../psrWebhook.js';

describe('psrWebhook SP-C fields', () => {
  beforeEach(() => {
    process.env.PSR_BASE_URL = 'http://psr.local';
    process.env.PSR_API_KEY = 'k';
  });
  afterEach(() => { vi.restoreAllMocks(); delete process.env.PSR_BASE_URL; delete process.env.PSR_API_KEY; });

  it('forwards contained, containment, and autoIRProfile', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    const signal = { category: 'ransomware', kind: 'ransomware_canary', severity: 'CRITICAL',
      title: 'canary tampered', status: 'firing', timestamp: 1700000000000,
      contained: true, containment: { isolated: true, killed: true } };
    const client = { id: 'c-x', name: 'Dev', companyId: 'co-1',
      autoIRProfile: { enabled: true, autoRestore: true, restoreAutonomy: 'gated' } };
    await fireServerSignalWebhook(signal, client);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.contained).toBe(true);
    expect(body.containment).toEqual({ isolated: true, killed: true });
    expect(body.autoIRProfile).toEqual({ enabled: true, autoRestore: true, restoreAutonomy: 'gated' });
  });
});
