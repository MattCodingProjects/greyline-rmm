import { describe, it, expect, beforeEach } from 'vitest';
import db from '../db.js';

const D = 24 * 60 * 60 * 1000;

describe('db.runRetention', () => {
  beforeEach(() => db._resetForTests());

  it('prunes aged threat events through the db seam and returns counts', () => {
    const NOW = 2_000_000_000_000;
    const co = db.createCompany({ name: 'Ret Co' });
    db.createEmailEvents({ companyId: co.id, events: [
      { externalId: 'a', type: 'phishing', severity: 'WARNING', sender: 's', recipient: 'r', subject: 'x', action: 'delivered', detectedAt: NOW - 400 * D, provider: 'm365' },
      { externalId: 'b', type: 'phishing', severity: 'WARNING', sender: 's', recipient: 'r', subject: 'y', action: 'delivered', detectedAt: NOW - 5 * D, provider: 'm365' },
    ] });
    const counts = db.runRetention(NOW);
    expect(counts.emailThreatEvents).toBe(1);
    expect(db.listEmailEvents(co.id, { limit: 100 }).map((e) => e.subject)).toEqual(['y']);
  });

  it('returns all-zero counts when nothing is expired', () => {
    const counts = db.runRetention(2_000_000_000_000);
    expect(Object.values(counts).every((n) => n === 0)).toBe(true);
  });

  // The POPIA data-minimisation control cites a DATED run, so a sweep that
  // pruned nothing must still leave proof it happened.
  it('records the run timestamp even when nothing was pruned', () => {
    const NOW = 2_000_000_000_000;
    expect(db.getLastRetentionRunAt()).toBeNull();
    db.runRetention(NOW);
    expect(db.getLastRetentionRunAt()).toBe(NOW);
  });

  it('advances the recorded run timestamp on a later sweep', () => {
    const NOW = 2_000_000_000_000;
    db.runRetention(NOW);
    db.runRetention(NOW + 5 * D);
    expect(db.getLastRetentionRunAt()).toBe(NOW + 5 * D);
  });
});
