import { describe, it, expect, beforeEach } from 'vitest';
import { check, _resetForTests, _sweep, _bucketCount } from '../middleware/perClientActionLimiter.js';

beforeEach(() => _resetForTests());

describe('perClientActionLimiter', () => {
  it('allows under the cap', () => {
    for (let i = 0; i < 60; i++) {
      expect(check('c1', 'kill_process').ok).toBe(true);
    }
  });

  it('blocks over the kill_process cap (60/hr)', () => {
    for (let i = 0; i < 60; i++) check('c1', 'kill_process');
    expect(check('c1', 'kill_process').ok).toBe(false);
  });

  it('blocks the 2nd reboot in the window (1/hr)', () => {
    expect(check('c1', 'reboot').ok).toBe(true);
    expect(check('c1', 'reboot').ok).toBe(false);
  });

  it('is keyed per-client (c1 over limit does not affect c2)', () => {
    for (let i = 0; i < 10; i++) check('c1', 'restart_service');
    expect(check('c1', 'restart_service').ok).toBe(false);
    expect(check('c2', 'restart_service').ok).toBe(true);
  });

  it('reports the window reset time', () => {
    for (let i = 0; i < 60; i++) check('c1', 'kill_process');
    const r = check('c1', 'kill_process');
    expect(r.ok).toBe(false);
    expect(typeof r.retryAfterSeconds).toBe('number');
    expect(r.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('blocks the 31st update_app in the window (30/hr)', () => {
    for (let i = 0; i < 30; i++) {
      expect(check('c1', 'update_app').ok).toBe(true);
    }
    expect(check('c1', 'update_app').ok).toBe(false);
  });

  it('blocks the 6th reset_printing_system in the window (5/hr)', () => {
    for (let i = 0; i < 5; i++) {
      expect(check('c1', 'reset_printing_system').ok).toBe(true);
    }
    expect(check('c1', 'reset_printing_system').ok).toBe(false);
  });

  it('blocks the 11th restart_audio in the window (10/hr)', () => {
    for (let i = 0; i < 10; i++) {
      expect(check('c1', 'restart_audio').ok).toBe(true);
    }
    expect(check('c1', 'restart_audio').ok).toBe(false);
  });

  it('blocks the 61st diagnose in the window (60/hr)', () => {
    for (let i = 0; i < 60; i++) {
      expect(check('c-x', 'diagnose').ok).toBe(true);
    }
    expect(check('c-x', 'diagnose').ok).toBe(false);
  });

  it('blocks the 3rd iisreset in the window (2/hr)', () => {
    expect(check('c1', 'iisreset').ok).toBe(true);
    expect(check('c1', 'iisreset').ok).toBe(true);
    expect(check('c1', 'iisreset').ok).toBe(false);
  });

  it('blocks the 7th disk_cleanup in the window (6/hr)', () => {
    for (let i = 0; i < 6; i++) expect(check('c1', 'disk_cleanup').ok).toBe(true);
    expect(check('c1', 'disk_cleanup').ok).toBe(false);
  });

  it('does not cap server_diagnostics under 60/hr', () => {
    for (let i = 0; i < 60; i++) expect(check('c1', 'server_diagnostics').ok).toBe(true);
    expect(check('c1', 'server_diagnostics').ok).toBe(false);
  });

  describe('memory bounding (idle-bucket eviction)', () => {
    it('creates one bucket per (client,type) and reuse does not grow the map', () => {
      for (let i = 0; i < 30; i++) check('c1', 'kill_process');
      expect(_bucketCount()).toBe(1);
    });

    it('_sweep evicts buckets whose timestamps are all older than the window', () => {
      const now = 1_000_000_000_000;
      check('c1', 'reboot', now);          // reboot window = 1h
      check('c2', 'kill_process', now);
      expect(_bucketCount()).toBe(2);
      // Sweep 2 hours later — everything is stale → all evicted.
      _sweep(now + 2 * 60 * 60 * 1000);
      expect(_bucketCount()).toBe(0);
    });

    it('_sweep keeps buckets that still hold a fresh timestamp', () => {
      const now = 1_000_000_000_000;
      check('c1', 'kill_process', now);                 // stale by sweep time
      check('c1', 'kill_process', now + 90 * 60 * 1000); // fresh at sweep time
      _sweep(now + 91 * 60 * 1000);
      expect(_bucketCount()).toBe(1);
    });

    it('an unrecognized (uncapped) action type never allocates a bucket', () => {
      expect(check('c1', 'list_processes').ok).toBe(true);
      expect(_bucketCount()).toBe(0);
    });
  });
});
