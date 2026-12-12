import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let psrClient;
const realFetch = globalThis.fetch;
beforeEach(() => {
  process.env.PSR_BASE_URL = 'http://psr.test';
  process.env.PSR_AUDIT_API_KEY = 'audit-key';
  delete require.cache[require.resolve('../psrClient.js')];
  psrClient = require('../psrClient.js');
});
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); delete process.env.PSR_BASE_URL; });

it('anchorAuditHead posts to /audit/anchor with X-API-Key and returns the signed anchor', async () => {
  const signed = { seq: 3, headHash: 'ab', ts: 't', psrSig: 'sig', keyId: 'k1', anchoredAt: 123 };
  globalThis.fetch = vi.fn(async (url, opts) => {
    expect(url).toBe('http://psr.test/audit/anchor');
    expect(opts.headers['X-API-Key']).toBe('audit-key');
    expect(JSON.parse(opts.body)).toMatchObject({ seq: 3, headHash: 'ab' });
    return { ok: true, status: 200, json: async () => signed };
  });
  await expect(psrClient.anchorAuditHead({ seq: 3, headHash: 'ab', ts: 't' })).resolves.toMatchObject(signed);
});

it('anchorAuditHead throws on a non-2xx', async () => {
  globalThis.fetch = vi.fn(async () => ({ ok: false, status: 500, text: async () => 'boom' }));
  await expect(psrClient.anchorAuditHead({ seq: 1, headHash: 'a', ts: 't' })).rejects.toThrow();
});

it('anchorAuditHead throws when PSR is unconfigured', async () => {
  delete process.env.PSR_BASE_URL;
  delete require.cache[require.resolve('../psrClient.js')];
  const pc = require('../psrClient.js');
  await expect(pc.anchorAuditHead({ seq: 1, headHash: 'a', ts: 't' })).rejects.toThrow(/not configured/i);
});

it('getAuditAnchors fetches /audit/anchors?since and returns the array', async () => {
  const anchors = [{ seq: 4, headHash: 'cc', psrSig: 's', keyId: 'k1', anchoredAt: 1 }];
  globalThis.fetch = vi.fn(async (url) => {
    expect(url).toBe('http://psr.test/audit/anchors?since=2');
    return { ok: true, status: 200, json: async () => anchors };
  });
  await expect(psrClient.getAuditAnchors(2)).resolves.toEqual(anchors);
});
