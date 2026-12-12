import { describe, it, expect, vi, afterEach } from 'vitest';
import { login, loginMfa, setupMfa, enableMfa, disableMfa } from './auth.js';

function mockFetch(status, body) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
}

describe('auth API', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('login returns the raw mfaRequired payload', async () => {
    vi.stubGlobal('fetch', mockFetch(200, { mfaRequired: true, mfaToken: 'tok' }));
    const r = await login('a@b.com', 'pw');
    expect(r).toEqual({ mfaRequired: true, mfaToken: 'tok' });
  });

  it('login returns the user payload for a non-MFA account', async () => {
    vi.stubGlobal('fetch', mockFetch(200, { user: { email: 'a@b.com' } }));
    const r = await login('a@b.com', 'pw');
    expect(r.user.email).toBe('a@b.com');
  });

  it('loginMfa throws a typed error on an invalid code (401)', async () => {
    vi.stubGlobal('fetch', mockFetch(401, { error: 'invalid code' }));
    await expect(loginMfa('tok', '000000')).rejects.toMatchObject({
      message: 'invalid code',
      status: 401,
    });
  });

  it('setupMfa returns secret + otpauthUrl', async () => {
    vi.stubGlobal('fetch', mockFetch(200, { secret: 'S', otpauthUrl: 'otpauth://x' }));
    expect(await setupMfa()).toEqual({ secret: 'S', otpauthUrl: 'otpauth://x' });
  });

  it('enableMfa returns backup codes', async () => {
    vi.stubGlobal('fetch', mockFetch(200, { backupCodes: ['a', 'b'] }));
    expect((await enableMfa('123456')).backupCodes).toHaveLength(2);
  });

  it('disableMfa resolves on success', async () => {
    vi.stubGlobal('fetch', mockFetch(200, { ok: true }));
    expect(await disableMfa('123456')).toEqual({ ok: true });
  });

  it('falls back to a generic message when the error body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => { throw new Error('not json'); },
    }));
    await expect(loginMfa('t', 'c')).rejects.toMatchObject({ message: 'request failed', status: 503 });
  });
});
