import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

let securityAlert;
let sent;

beforeEach(() => {
  // Fresh module each test → fresh cooldown map.
  delete require.cache[require.resolve('../securityAlert.js')];
  securityAlert = require('../securityAlert.js');
  sent = [];
  securityAlert._setSender((payload) => { sent.push(payload); return Promise.resolve(); });
});

function entry(over = {}) {
  return {
    ts: '2026-06-03T00:00:00.000Z',
    userId: 'u-1',
    userEmail: 'a@x.com',
    ip: '203.0.113.1',
    method: 'POST',
    path: '/api/auth/login',
    detail: 'email=a@x.com',
    ...over,
  };
}

describe('securityAlert.maybeAlert', () => {
  it('sends for an allowlisted action', () => {
    securityAlert.maybeAlert('login_failure', entry());
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain('login_failure');
    expect(sent[0].subject).toContain('a@x.com');
    expect(sent[0].text).toContain('203.0.113.1');
    expect(sent[0].text).toContain('A login attempt failed');
  });

  it('ignores non-allowlisted actions', () => {
    securityAlert.maybeAlert('login_success', entry());
    securityAlert.maybeAlert('client.update', entry());
    expect(sent).toHaveLength(0);
  });

  it('suppresses a repeat of the same action+actor within cooldown', () => {
    securityAlert.maybeAlert('login_failure', entry());
    securityAlert.maybeAlert('login_failure', entry());
    expect(sent).toHaveLength(1);
  });

  it('does not suppress a different actor', () => {
    securityAlert.maybeAlert('login_failure', entry({ userEmail: 'a@x.com' }));
    securityAlert.maybeAlert('login_failure', entry({ userEmail: 'b@x.com' }));
    expect(sent).toHaveLength(2);
  });

  it('falls back through userId then ip then "unknown" for the actor', () => {
    securityAlert.maybeAlert('agent_enroll_failure', entry({ userEmail: null, userId: null, ip: null }));
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain('unknown');
  });

  it('does not collapse anonymous events from different IPs onto one cooldown key', () => {
    // audit.js sets userId:'anonymous' for unauthenticated events. Keying on that
    // literal would let ONE failure silence fleet-wide brute-force alerts. Two
    // different source IPs must each alert.
    securityAlert.maybeAlert('login_failure', entry({ userEmail: null, userId: 'anonymous', ip: '198.51.100.7' }));
    securityAlert.maybeAlert('login_failure', entry({ userEmail: null, userId: 'anonymous', ip: '198.51.100.8' }));
    expect(sent).toHaveLength(2);
  });

  it('still dedups repeat anonymous events from the SAME IP within cooldown', () => {
    securityAlert.maybeAlert('login_failure', entry({ userEmail: null, userId: 'anonymous', ip: '198.51.100.7' }));
    securityAlert.maybeAlert('login_failure', entry({ userEmail: null, userId: 'anonymous', ip: '198.51.100.7' }));
    expect(sent).toHaveLength(1);
  });
});
