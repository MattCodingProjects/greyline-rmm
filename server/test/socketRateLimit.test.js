import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// Pure sliding-window limiter used to throttle per-socket agent events
// (threat_alert/health_report/action_result/backup_result) — pentest finding A3:
// no socket-level rate limiting let a rogue flood alerts, email-bomb a tenant, and
// evict other tenants' history from the global alert ring buffer.
const { rateLimit } = require('../socketRateLimit.js');

describe('rateLimit (pure sliding window)', () => {
  it('allows up to max within a window, blocks the excess', () => {
    const buckets = {};
    for (let i = 1; i <= 5; i++) {
      expect(rateLimit(buckets, 'ev', 1000, 5, 60000)).toBe(false); // 1..5 allowed
    }
    expect(rateLimit(buckets, 'ev', 1000, 5, 60000)).toBe(true);  // 6th blocked
    expect(rateLimit(buckets, 'ev', 1000, 5, 60000)).toBe(true);  // still blocked
  });

  it('resets after the window elapses', () => {
    const buckets = {};
    for (let i = 1; i <= 5; i++) rateLimit(buckets, 'ev', 1000, 5, 60000);
    expect(rateLimit(buckets, 'ev', 1000, 5, 60000)).toBe(true);           // blocked in window
    expect(rateLimit(buckets, 'ev', 1000 + 60001, 5, 60000)).toBe(false);  // new window: allowed
  });

  it('keys independently per event name', () => {
    const buckets = {};
    for (let i = 1; i <= 5; i++) rateLimit(buckets, 'a', 1000, 5, 60000);
    expect(rateLimit(buckets, 'a', 1000, 5, 60000)).toBe(true);   // 'a' exhausted
    expect(rateLimit(buckets, 'b', 1000, 5, 60000)).toBe(false);  // 'b' independent
  });
});

// Finding 4: the limiter must survive a reconnect. index.js holds buckets in a Map
// keyed by clientId (not on socket.data), so a fresh socket for the same clientId
// shares the same buckets and its counter keeps counting. This models that lifecycle
// (get-or-create + bucketsExpired) exactly as index.js wires it.
describe('per-client bucket lifecycle (reconnect can not reset the limit)', () => {
  const byClient = new Map();
  const bucketsFor = (cid) => { if (!byClient.has(cid)) byClient.set(cid, {}); return byClient.get(cid); };
  const bucketsExpired = (b, now) => Object.values(b).every((w) => now > w.reset);

  it('a reconnecting client keeps its exhausted counter', () => {
    byClient.clear();
    // "socket 1" floods to the cap.
    for (let i = 1; i <= 5; i++) rateLimit(bucketsFor('c1'), 'ev', 1000, 5, 60000);
    expect(rateLimit(bucketsFor('c1'), 'ev', 1000, 5, 60000)).toBe(true); // capped
    // "reconnect": brand-new socket, SAME clientId → same buckets, still capped.
    expect(rateLimit(bucketsFor('c1'), 'ev', 1000, 5, 60000)).toBe(true);
    // A different client is unaffected.
    expect(rateLimit(bucketsFor('c2'), 'ev', 1000, 5, 60000)).toBe(false);
  });

  it('prunes only once every window has elapsed', () => {
    byClient.clear();
    const b = bucketsFor('c1');
    rateLimit(b, 'ev', 1000, 5, 60000);
    expect(bucketsExpired(b, 1000)).toBe(false);       // window still open → keep
    expect(bucketsExpired(b, 1000 + 60001)).toBe(true); // elapsed → safe to drop
  });
});
