// alertPolicy.test.js — per-type notification policy classification.
// event  = every distinct occurrence notifies (dedup by detail, daily cap)
// remind = once-until-resolved + daily reminder email while open
// once   = default: one alert until resolved (2026-07-08 behavior)
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { policyFor, EVENT_TYPES, REMIND_TYPES } = require('../data/alertPolicy.js');

describe('alertPolicy.policyFor', () => {
  it('classifies event types', () => {
    expect(policyFor('Unexpected Shutdown')).toBe('event');
    expect(policyFor('Malware Process Detected')).toBe('event');
  });

  it('classifies remind types', () => {
    for (const t of ['Firewall Disabled', 'Antivirus Not Active', 'Gatekeeper Disabled', 'XProtect Not Found']) {
      expect(policyFor(t)).toBe('remind');
    }
  });

  it('defaults everything else (and null/undefined) to once', () => {
    expect(policyFor('Disk Almost Full')).toBe('once');
    expect(policyFor('macOS Updates Available')).toBe('once');
    expect(policyFor('Device Under Sustained Resource Pressure')).toBe('once');
    expect(policyFor('Some Future Type')).toBe('once');
    expect(policyFor(null)).toBe('once');
    expect(policyFor(undefined)).toBe('once');
  });

  it('exports the sets (used by db reminder query)', () => {
    expect(EVENT_TYPES.has('Unexpected Shutdown')).toBe(true);
    expect(REMIND_TYPES.has('Firewall Disabled')).toBe(true);
  });
});
