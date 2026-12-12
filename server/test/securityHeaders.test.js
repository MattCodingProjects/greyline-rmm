import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const securityHeaders = require('../middleware/securityHeaders.js');

function run(env) {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = env;
  const headers = {};
  const res = { setHeader: (k, v) => { headers[k] = v; } };
  let nexted = false;
  securityHeaders({}, res, () => { nexted = true; });
  process.env.NODE_ENV = prev;
  return { headers, nexted };
}

describe('securityHeaders middleware', () => {
  it('sets nosniff, frameguard, and referrer-policy on every response', () => {
    const { headers, nexted } = run('test');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(nexted).toBe(true);
  });

  it('omits HSTS outside production (dev/test over plain HTTP)', () => {
    const { headers } = run('test');
    expect(headers['Strict-Transport-Security']).toBeUndefined();
  });

  it('sets HSTS in production', () => {
    const { headers } = run('production');
    expect(headers['Strict-Transport-Security']).toMatch(/max-age=\d+/);
    expect(headers['Strict-Transport-Security']).toMatch(/includeSubDomains/);
  });
});
