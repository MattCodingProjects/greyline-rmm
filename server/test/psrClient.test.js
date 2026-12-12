import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let registerIdentity;
beforeEach(() => {
  process.env.PSR_BASE_URL = 'http://psr.test';
  process.env.PSR_API_KEY = 'psr-key-123';
  delete process.env.PSR_ONBOARD_API_KEY;
  delete require.cache[require.resolve('../psrClient.js')];
  ({ registerIdentity } = require('../psrClient.js'));
});

describe('registerIdentity', () => {
  it('POSTs to /identity/register with X-API-Key and returns tenantId', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ tenantId: 't-1', personId: 'p-1' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const out = await registerIdentity({ company: 'Acme', personName: 'Jane', phone: '+2782', clientId: 'c-1', friendlyName: 'PC' });
    expect(out).toEqual({ tenantId: 't-1', personId: 'p-1' });
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('http://psr.test/identity/register');
    expect(opts.headers['X-API-Key']).toBe('psr-key-123');
    expect(JSON.parse(opts.body)).toMatchObject({ company: 'Acme', clientId: 'c-1' });
  });

  it('prefers the dedicated PSR_ONBOARD_API_KEY over PSR_API_KEY', async () => {
    process.env.PSR_ONBOARD_API_KEY = 'onboard-key-xyz';
    delete require.cache[require.resolve('../psrClient.js')];
    ({ registerIdentity } = require('../psrClient.js'));
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ tenantId: 't-1', personId: 'p-1' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await registerIdentity({ company: 'Acme', personName: 'Jane', phone: '+2782', clientId: 'c-1' });
    const [, opts] = fetchMock.mock.calls[0];
    expect(opts.headers['X-API-Key']).toBe('onboard-key-xyz');
  });

  it('throws on non-2xx with status in the message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ detail: 'dup' }) }));
    await expect(registerIdentity({ company: 'A', personName: 'B', phone: '+1', clientId: 'c' }))
      .rejects.toThrow(/409/);
  });

  it('throws a clear error when PSR is not configured', async () => {
    delete process.env.PSR_BASE_URL;
    delete require.cache[require.resolve('../psrClient.js')];
    const m = require('../psrClient.js');
    await expect(m.registerIdentity({ company: 'A', personName: 'B', phone: '+1', clientId: 'c' }))
      .rejects.toThrow(/not configured/i);
  });
});
