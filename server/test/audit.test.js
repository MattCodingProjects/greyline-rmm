import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let audit;
let logFile;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-audit-'));
  logFile = path.join(tmp, 'audit.log');
  process.env.AUDIT_LOG_FILE = logFile;
  delete require.cache[require.resolve('../audit.js')];
  delete require.cache[require.resolve('../securityAlert.js')];
  audit = require('../audit.js');
});

afterEach(() => {
  delete process.env.AUDIT_LOG_FILE;
});

function read() {
  // 200ms was not always enough under parallel-suite CPU load (perf-harness tests
  // spawn real node children); the appendFile write lands via the libuv threadpool,
  // so a longer synchronous deadline is safe and only pays when the write is slow.
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').length > 0) break;
  }
  return fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
}

describe('audit log', () => {
  it('captures user identity and the trusted req.ip (not a forged X-Forwarded-For)', async () => {
    const req = {
      method: 'POST', path: '/api/actions',
      // A client-forged left-most XFF must NOT be trusted; Express's trust-proxy-aware
      // req.ip is the authoritative source.
      headers: { 'x-forwarded-for': '1.2.3.4' },
      ip: '203.0.113.1',
      socket: { remoteAddress: '127.0.0.1' },
      user: { id: 'u-1', email: 'alice@example.com' },
    };
    audit.log(req, 'remote_action', 'type=reboot clientId=c1');
    await new Promise(r => setTimeout(r, 50));
    const entries = read();
    expect(entries).toHaveLength(1);
    expect(entries[0].userId).toBe('u-1');
    expect(entries[0].userEmail).toBe('alice@example.com');
    expect(entries[0].action).toBe('remote_action');
    expect(entries[0].detail).toBe('type=reboot clientId=c1');
    expect(entries[0].ip).toBe('203.0.113.1');
  });

  it('ignores the forgeable left-most X-Forwarded-For and records req.ip', async () => {
    const req = {
      method: 'POST', path: '/api/auth/login',
      headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }, // attacker-controlled
      ip: '203.0.113.9',                                   // Express trust-proxy result
      socket: { remoteAddress: '127.0.0.1' },
    };
    audit.log(req, 'login_attempt', 'email=x@y.com');
    await new Promise(r => setTimeout(r, 50));
    expect(read()[0].ip).toBe('203.0.113.9');
  });

  it('falls back to socket.remoteAddress when req.ip is absent', async () => {
    const req = { method: 'POST', path: '/api/auth/login', headers: {}, socket: { remoteAddress: '10.0.0.5' } };
    audit.log(req, 'login_attempt', 'email=x@y.com');
    await new Promise(r => setTimeout(r, 50));
    expect(read()[0].ip).toBe('10.0.0.5');
  });

  it('records anonymous when req.user is missing', async () => {
    const req = { method: 'POST', path: '/api/auth/login', headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    audit.log(req, 'login_attempt', 'email=bob@x.com');
    await new Promise(r => setTimeout(r, 50));
    const entries = read();
    expect(entries[0].userId).toBe('anonymous');
    expect(entries[0].userEmail).toBeNull();
  });

  it('fires a security alert for an allowlisted action and still writes the log', async () => {
    const securityAlert = require('../securityAlert.js');
    const sent = [];
    securityAlert._setSender((p) => { sent.push(p); return Promise.resolve(); });
    const req = { method: 'POST', path: '/api/auth/login', headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    audit.log(req, 'login_failure', 'email=bad@x.com');
    await new Promise(r => setTimeout(r, 30));
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain('login_failure');
    expect(read()[0].action).toBe('login_failure'); // audit write survived
  });

  it('does not alert for a routine (non-allowlisted) action', async () => {
    const securityAlert = require('../securityAlert.js');
    const sent = [];
    securityAlert._setSender((p) => { sent.push(p); return Promise.resolve(); });
    const req = { method: 'PATCH', path: '/api/clients/c1', headers: {}, socket: {}, user: { id: 'u1', email: 'op@x.com' } };
    audit.log(req, 'client.update', 'id=c1');
    await new Promise(r => setTimeout(r, 30));
    expect(sent).toHaveLength(0);
    expect(read()[0].action).toBe('client.update');
  });

  it('still writes the audit line when the security-alert hook throws', async () => {
    const securityAlert = require('../securityAlert.js');
    securityAlert._setSender(() => { throw new Error('sender exploded'); });
    const req = { method: 'POST', path: '/api/auth/login', headers: {}, socket: { remoteAddress: '1.2.3.4' } };
    expect(() => audit.log(req, 'login_failure', 'email=bad@x.com')).not.toThrow();
    await new Promise(r => setTimeout(r, 50));
    expect(read()[0].action).toBe('login_failure'); // audit write survived the hook throw
  });
});
