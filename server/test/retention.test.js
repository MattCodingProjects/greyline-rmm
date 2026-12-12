import { describe, it, expect } from 'vitest';
import { loadRetentionConfig, pruneExpired } from '../security/retention.js';

const D = 24 * 60 * 60 * 1000;
const NOW = 1_000_000_000_000;

describe('retention config', () => {
  it('applies defaults and clamps floors', () => {
    expect(loadRetentionConfig({})).toEqual({
      threatDays: 365, scanDays: 365, sessionDays: 395, incidentDays: 365,
      scansPerCompany: 60, packsPerCompany: 12, maxEvents: 100000,
    });
    const clamped = loadRetentionConfig({ RETENTION_THREAT_DAYS: '0', RETENTION_MAX_EVENTS: '5' });
    expect(clamped.threatDays).toBe(1);
    expect(clamped.maxEvents).toBe(1000);
  });
});

describe('pruneExpired on an empty store', () => {
  it('returns all-zero counts and touches nothing', () => {
    const counts = pruneExpired({}, NOW, loadRetentionConfig({}));
    expect(counts).toEqual({
      emailThreatEvents: 0, edrAlertEvents: 0, securityScans: 0,
      securityFindings: 0, trainingPacks: 0, trainingSessions: 0, incidents: 0,
    });
  });
});

describe('email + EDR window pruning', () => {
  const cfg = loadRetentionConfig({});
  const old = NOW - 400 * D;
  const fresh = NOW - 10 * D;

  it('prunes aged threat events but keeps in-window ones', () => {
    const store = {
      emailThreatEvents: [
        { id: 'e-old', companyId: 'c1', detectedAt: old },
        { id: 'e-new', companyId: 'c1', detectedAt: fresh },
      ],
      edrAlertEvents: [
        { id: 'x-old', companyId: 'c1', detectedAt: old },
        { id: 'x-new', companyId: 'c1', detectedAt: fresh },
      ],
      incidents: [],
    };
    const counts = pruneExpired(store, NOW, cfg);
    expect(store.emailThreatEvents.map((r) => r.id)).toEqual(['e-new']);
    expect(store.edrAlertEvents.map((r) => r.id)).toEqual(['x-new']);
    expect(counts.emailThreatEvents).toBe(1);
    expect(counts.edrAlertEvents).toBe(1);
  });

  it('never prunes a record referenced by an open or acknowledged incident', () => {
    const store = {
      emailThreatEvents: [{ id: 'e-old', companyId: 'c1', detectedAt: old }],
      edrAlertEvents: [{ id: 'x-old', companyId: 'c1', detectedAt: old }],
      incidents: [
        { id: 'i1', status: 'open', signalRefs: [{ kind: 'email_threat', refId: 'e-old' }] },
        { id: 'i2', status: 'acknowledged', signalRefs: [{ kind: 'edr_alert', refId: 'x-old' }] },
      ],
    };
    pruneExpired(store, NOW, cfg);
    expect(store.emailThreatEvents.map((r) => r.id)).toEqual(['e-old']);
    expect(store.edrAlertEvents.map((r) => r.id)).toEqual(['x-old']);
  });

  it('prunes an aged record referenced only by a resolved incident', () => {
    const store = {
      emailThreatEvents: [{ id: 'e-old', companyId: 'c1', detectedAt: old }],
      incidents: [{ id: 'i1', status: 'resolved', signalRefs: [{ kind: 'email_threat', refId: 'e-old' }] }],
    };
    pruneExpired(store, NOW, cfg);
    expect(store.emailThreatEvents).toEqual([]);
  });
});

describe('event count-cap backstop', () => {
  const fresh = NOW - 1000;
  const cfg = loadRetentionConfig({ RETENTION_MAX_EVENTS: '1000' });

  it('prunes oldest in-window events down to the cap', () => {
    const events = [];
    for (let i = 0; i < 1005; i++) events.push({ id: 'e' + i, companyId: 'c1', detectedAt: fresh + i });
    const store = { emailThreatEvents: events, incidents: [] };
    const counts = pruneExpired(store, NOW, cfg);
    expect(store.emailThreatEvents.length).toBe(1000);
    expect(counts.emailThreatEvents).toBe(5);
    expect(store.emailThreatEvents.find((r) => r.id === 'e0')).toBeUndefined();
    expect(store.emailThreatEvents.find((r) => r.id === 'e1004')).toBeDefined();
  });

  it('never drops a protected record even to honor the cap', () => {
    const events = [];
    for (let i = 0; i < 1001; i++) events.push({ id: 'e' + i, companyId: 'c1', detectedAt: fresh + i });
    const store = {
      emailThreatEvents: events,
      incidents: [{ id: 'i1', status: 'open', signalRefs: [{ kind: 'email_threat', refId: 'e0' }] }],
    };
    pruneExpired(store, NOW, cfg);
    expect(store.emailThreatEvents.find((r) => r.id === 'e0')).toBeDefined();
    expect(store.emailThreatEvents.length).toBe(1000);
  });
});

describe('scans + findings pruning', () => {
  const cfg = loadRetentionConfig({ RETENTION_SCANS_PER_COMPANY: '2' });
  const scan = (id, companyId, daysAgo) => ({ id, companyId, scannedAt: NOW - daysAgo * D });
  const finding = (id, scanId, companyId) => ({ id, scanId, companyId });

  it('keeps the latest scan per company even when older than the window', () => {
    const store = {
      securityScans: [scan('s-ancient', 'c1', 800)],
      securityFindings: [finding('f1', 's-ancient', 'c1')],
      incidents: [],
    };
    pruneExpired(store, NOW, cfg);
    expect(store.securityScans.map((s) => s.id)).toEqual(['s-ancient']);
    expect(store.securityFindings.map((f) => f.id)).toEqual(['f1']);
  });

  it('prunes aged non-latest scans and cascades their findings', () => {
    const store = {
      securityScans: [scan('s-new', 'c1', 5), scan('s-old', 'c1', 800)],
      securityFindings: [finding('f-new', 's-new', 'c1'), finding('f-old', 's-old', 'c1')],
      incidents: [],
    };
    const counts = pruneExpired(store, NOW, cfg);
    expect(store.securityScans.map((s) => s.id)).toEqual(['s-new']);
    expect(store.securityFindings.map((f) => f.id)).toEqual(['f-new']);
    expect(counts.securityScans).toBe(1);
    expect(counts.securityFindings).toBe(1);
  });

  it('keeps only the newest N in-window scans per company (plus latest guarantee)', () => {
    const store = {
      securityScans: [scan('s1', 'c1', 3), scan('s2', 'c1', 6), scan('s3', 'c1', 9)],
      securityFindings: [],
      incidents: [],
    };
    pruneExpired(store, NOW, cfg);
    expect(store.securityScans.map((s) => s.id).sort()).toEqual(['s1', 's2']);
  });

  it('protects a scan whose finding is referenced by an open incident', () => {
    const store = {
      securityScans: [scan('s-new', 'c1', 5), scan('s-old', 'c1', 800)],
      securityFindings: [finding('f-old', 's-old', 'c1')],
      incidents: [{ id: 'i1', status: 'open', signalRefs: [{ kind: 'vuln_finding', refId: 'f-old' }] }],
    };
    pruneExpired(store, NOW, cfg);
    expect(store.securityScans.map((s) => s.id).sort()).toEqual(['s-new', 's-old']);
    expect(store.securityFindings.map((f) => f.id)).toEqual(['f-old']);
  });
});

describe('training sessions + packs pruning', () => {
  const cfg = loadRetentionConfig({ RETENTION_PACKS_PER_COMPANY: '2' });

  it('keeps sessions inside the 13-month window and prunes older ones', () => {
    const store = {
      trainingSessions: [
        { id: 'ses-12mo', companyId: 'c1', deliveredAt: NOW - 380 * D },
        { id: 'ses-14mo', companyId: 'c1', deliveredAt: NOW - 430 * D },
      ],
      incidents: [],
    };
    const counts = pruneExpired(store, NOW, cfg);
    expect(store.trainingSessions.map((s) => s.id)).toEqual(['ses-12mo']);
    expect(counts.trainingSessions).toBe(1);
  });

  it('keeps only the newest N packs per company, isolated per company', () => {
    const store = {
      trainingPacks: [
        { id: 'p1', companyId: 'c1', createdAt: NOW - 1 * D },
        { id: 'p2', companyId: 'c1', createdAt: NOW - 2 * D },
        { id: 'p3', companyId: 'c1', createdAt: NOW - 3 * D },
        { id: 'q1', companyId: 'c2', createdAt: NOW - 5 * D },
      ],
      incidents: [],
    };
    const counts = pruneExpired(store, NOW, cfg);
    expect(store.trainingPacks.map((p) => p.id).sort()).toEqual(['p1', 'p2', 'q1']);
    expect(counts.trainingPacks).toBe(1);
  });
});

describe('resolved-incident age pruning + audit chain safety', () => {
  const cfg = loadRetentionConfig({});

  it('prunes aged resolved incidents but keeps aged open/acknowledged ones', () => {
    const store = {
      incidents: [
        { id: 'i-res-old', status: 'resolved', createdAt: NOW - 400 * D, signalRefs: [] },
        { id: 'i-open-old', status: 'open', createdAt: NOW - 400 * D, signalRefs: [] },
        { id: 'i-ack-old', status: 'acknowledged', createdAt: NOW - 400 * D, signalRefs: [] },
        { id: 'i-res-new', status: 'resolved', createdAt: NOW - 5 * D, signalRefs: [] },
      ],
    };
    const counts = pruneExpired(store, NOW, cfg);
    expect(store.incidents.map((i) => i.id).sort()).toEqual(['i-ack-old', 'i-open-old', 'i-res-new']);
    expect(counts.incidents).toBe(1);
  });

  it('never touches the audit chain', () => {
    const chain = [{ seq: 1, hash: 'a' }, { seq: 2, hash: 'b' }];
    const store = {
      auditChain: chain,
      emailThreatEvents: [{ id: 'e', companyId: 'c1', detectedAt: NOW - 999 * D }],
      incidents: [],
    };
    pruneExpired(store, NOW, cfg);
    expect(store.auditChain).toBe(chain);
    expect(store.auditChain).toHaveLength(2);
  });
});
