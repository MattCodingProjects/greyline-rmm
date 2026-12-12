import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let psrClient;
beforeEach(() => {
  process.env.PSR_BASE_URL = 'http://psr.test';
  process.env.PSR_API_KEY = 'k-general';
  delete require.cache[require.resolve('../psrClient.js')];
  psrClient = require('../psrClient.js');
});
afterEach(() => vi.unstubAllGlobals());

describe('deregisterTenant', () => {
  it('POSTs tenantId to /identity/deregister with the general API key', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, removed: { people: 1, phones: 1, devices: 2 } }) });
    vi.stubGlobal('fetch', fetchMock);
    const out = await psrClient.deregisterTenant('t-acme');
    expect(out.removed.devices).toBe(2);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('http://psr.test/identity/deregister');
    expect(opts.headers['X-API-Key']).toBe('k-general');
    expect(JSON.parse(opts.body)).toEqual({ tenantId: 't-acme' });
  });

  it('throws on non-2xx', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }));
    await expect(psrClient.deregisterTenant('t-acme')).rejects.toThrow(/HTTP 500/);
  });

  it('throws when PSR is unconfigured', async () => {
    delete process.env.PSR_BASE_URL;
    delete require.cache[require.resolve('../psrClient.js')];
    psrClient = require('../psrClient.js');
    await expect(psrClient.deregisterTenant('t-acme')).rejects.toThrow(/not configured/);
  });
});
