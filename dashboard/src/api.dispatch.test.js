import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./v2/lib/operatorSigning', () => ({
  getEnrolledKey: vi.fn(),
  signEnvelope: vi.fn(async () => 'SIGB64'),
}));

let lastPost;
beforeEach(() => { lastPost = null; vi.resetModules(); });

it('attaches operator provenance when a key is enrolled', async () => {
  const signing = await import('./v2/lib/operatorSigning');
  signing.getEnrolledKey.mockResolvedValue({ keyId: 'op1', privateKey: {} });

  // Intercept fetch
  globalThis.fetch = vi.fn(async (url, opts) => {
    lastPost = { url, body: JSON.parse(opts.body) };
    return { ok: true, status: 200, json: async () => ({ actionId: lastPost.body.actionId, status: 'sent' }) };
  });

  const { dispatchAction } = await import('./api');
  await dispatchAction('dev-1', 'flush_dns', {});
  expect(lastPost.body.provenance).toMatchObject({ signer: 'operator', keyId: 'op1', sig: 'SIGB64' });
  expect(typeof lastPost.body.actionId).toBe('string');
  expect(lastPost.body.provenance.issuedAt).toEqual(expect.any(Number));
});

it('posts a bare body when no key is enrolled', async () => {
  const signing = await import('./v2/lib/operatorSigning');
  signing.getEnrolledKey.mockResolvedValue(null);
  globalThis.fetch = vi.fn(async (url, opts) => {
    lastPost = { url, body: JSON.parse(opts.body) };
    return { ok: true, status: 200, json: async () => ({ status: 'sent' }) };
  });
  const { dispatchAction } = await import('./api');
  await dispatchAction('dev-1', 'flush_dns', {});
  expect(lastPost.body.provenance).toBeUndefined();
});
