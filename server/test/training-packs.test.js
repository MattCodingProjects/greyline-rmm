import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db, snapshotModules, buildSignalSnapshot;

const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-trpk-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  ({ snapshotModules, buildSignalSnapshot } = require('../security/training/packs.js'));
});

describe('snapshotModules', () => {
  it('deep-copies only the public content fields', () => {
    const mod = db.listTrainingModules()[0];
    const snap = snapshotModules([mod]);
    expect(snap[0]).toEqual({ slug: mod.slug, title: mod.title, summary: mod.summary, sections: mod.sections });
    snap[0].sections[0].heading = 'MUTATED';
    expect(db.listTrainingModules()[0].sections[0].heading).not.toBe('MUTATED'); // no shared references
  });
});

describe('buildSignalSnapshot', () => {
  it('counts company-scoped signals inside the 90-day window only', () => {
    const now = Date.now();
    db.createEmailEvents({ companyId: 'co-A', events: [
      { externalId: 'e1', type: 'phishing', severity: 'HIGH', sender: 's', recipient: 'r', subject: 'x', action: 'delivered', detectedAt: now - DAY, provider: 'm365', triage: null },
      { externalId: 'e2', type: 'phishing', severity: 'HIGH', sender: 's', recipient: 'r', subject: 'x', action: 'blocked', detectedAt: now - DAY, provider: 'm365', triage: null },
      { externalId: 'e3', type: 'malware', severity: 'HIGH', sender: 's', recipient: 'r', subject: 'x', action: 'blocked', detectedAt: now - 100 * DAY, provider: 'm365', triage: null }, // outside window
    ] });
    db.createEmailEvents({ companyId: 'co-B', events: [
      { externalId: 'e4', type: 'phishing', severity: 'HIGH', sender: 's', recipient: 'r', subject: 'x', action: 'delivered', detectedAt: now - DAY, provider: 'm365', triage: null },
    ] });
    db.createSecurityScanWithFindings({ companyId: 'co-A',
      scan: { scannedAt: now - 2 * DAY, source: 'audit_tool', toolVersion: '1', company: 'A', riskScore: 50, riskLevel: 'HIGH', deviceCount: 1, rawSummary: {}, findings: [] },
      findings: [
        { fingerprint: 'f1', severity: 'CRITICAL', category: 'SECURITY', deviceIp: '10.0.0.1', title: 't', message: 'm', recommendation: 'r', cveId: null, cvss: null, status: 'open', isNew: true, firstSeenAt: 1, lastSeenAt: 1, triage: null },
        { fingerprint: 'f2', severity: 'WARNING', category: 'SECURITY', deviceIp: '10.0.0.1', title: 't', message: 'm', recommendation: 'r', cveId: null, cvss: null, status: 'resolved', isNew: false, firstSeenAt: 1, lastSeenAt: 1, triage: null },
      ], newCount: 1, resolvedCount: 0 });
    db.createEdrAlerts({ companyId: 'co-A', alerts: [
      { externalId: 'a1', title: 'EDR', category: 'malware', severity: 'CRITICAL', vendorSeverity: 'high', status: 'active', deviceName: 'PC', deviceIp: '10.0.0.1', user: 'u', detectedAt: now - DAY, provider: 'defender', triage: null },
    ] });
    db.createIncident({ companyId: 'co-A', severity: 'CRITICAL', title: 'Inc', signalRef: { kind: 'edr_alert', refId: 'a1' }, correlationKeys: [], signalAt: now - DAY });

    const snap = buildSignalSnapshot('co-A', db, now);
    expect(snap.periodDays).toBe(90);
    expect(snap.emailThreats).toEqual({ total: 2, delivered: 1, blocked: 1, quarantined: 0, byType: { phishing: 2 } });
    expect(snap.vulnFindings.open).toBe(1); // resolved finding excluded
    expect(snap.vulnFindings.bySeverity.CRITICAL).toBe(1);
    expect(snap.vulnFindings.scannedAt).toBe(now - 2 * DAY);
    expect(snap.edrAlerts).toEqual({ total: 1, active: 1, bySeverity: { CRITICAL: 1 } });
    expect(snap.incidents).toEqual({ opened: 1, critical: 1 });
  });
  it('is honestly zero for a company with no data', () => {
    const snap = buildSignalSnapshot('co-empty', db, Date.now());
    expect(snap.emailThreats.total).toBe(0);
    expect(snap.vulnFindings).toEqual({ open: 0, bySeverity: { CRITICAL: 0, WARNING: 0, INFO: 0 }, scannedAt: null, stale: false });
    expect(snap.edrAlerts.total).toBe(0);
    expect(snap.incidents).toEqual({ opened: 0, critical: 0 });
  });
});
