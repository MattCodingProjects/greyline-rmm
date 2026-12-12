// server/test/compliance-popia.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db, buildPopiaReport;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-popia-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  ({ buildPopiaReport } = require('../security/compliance/popiaReport.js'));
});

function seedScan(companyId, scannedAt = Date.now()) {
  const scan = { scannedAt, source: 'audit_tool', toolVersion: '1', company: 'Demo Co', riskScore: 80, riskLevel: 'HIGH', deviceCount: 2, rawSummary: {}, findings: [] };
  const findings = [
    { fingerprint: 'a', severity: 'CRITICAL', category: 'SECURITY', deviceIp: '10.0.0.1', title: 'vsftpd backdoor', message: 'CVE-2011-2523 backdoor', recommendation: 'r', cveId: 'CVE-2011-2523', cvss: 10, status: 'open', isNew: true, firstSeenAt: 1, lastSeenAt: 1, triage: null },
    { fingerprint: 'b', severity: 'WARNING', category: 'SECURITY', deviceIp: '10.0.0.2', title: 'RDP exposed', message: 'RDP (port 3389) is exposed', recommendation: 'r', cveId: null, cvss: null, status: 'open', isNew: true, firstSeenAt: 1, lastSeenAt: 1, triage: null },
  ];
  db.createSecurityScanWithFindings({ companyId, scan, findings, newCount: 2, resolvedCount: 0 });
}

function seedCleanScan(companyId, scannedAt) {
  const scan = { scannedAt, source: 'audit_tool', toolVersion: '1', company: 'Demo Co', riskScore: 10, riskLevel: 'LOW', deviceCount: 2, rawSummary: {}, findings: [] };
  const findings = [
    { fingerprint: 'c', severity: 'WARNING', category: 'SECURITY', deviceIp: '10.0.0.3', title: 'Outdated TLS version', message: 'TLS 1.0 still enabled', recommendation: 'r', cveId: null, cvss: null, status: 'open', isNew: true, firstSeenAt: 1, lastSeenAt: 1, triage: null },
  ];
  db.createSecurityScanWithFindings({ companyId, scan, findings, newCount: 1, resolvedCount: 0 });
}

describe('buildPopiaReport', () => {
  it('synthesises 9 controls with correct statuses and posture', () => {
    const companyId = 'co-A';
    seedScan(companyId);
    db.createEmailEvents({ companyId, events: [
      { externalId: 'e1', type: 'phishing', severity: 'CRITICAL', sender: 's', recipient: 'r', subject: 'x', action: 'delivered', detectedAt: Date.now(), provider: 'm365', triage: null },
    ] });
    db.upsertComplianceAttestation(companyId, { backupsTested: true, encryptionAtRest: true, mfaEnforced: false, awarenessTraining: true, notes: '' }, 'tech');

    const r = buildPopiaReport(companyId, db, 'Demo Co');
    expect(r.company).toBe('Demo Co');
    expect(r.controls).toHaveLength(9);
    const byArea = Object.fromEntries(r.controls.map((c) => [c.area, c]));
    expect(byArea['Vulnerability & patch management'].status).toBe('gap');       // has criticals
    expect(byArea['Access control & network exposure'].status).toBe('partial');  // RDP exposed = WARNING match
    expect(byArea['Email security & anti-phishing'].status).toBe('partial');     // a delivered threat
    expect(byArea['Multi-factor authentication'].status).toBe('gap');            // attested false
    expect(byArea['Backup & recovery'].status).toBe('met');                      // attested true
    expect(r.tally.gap).toBeGreaterThanOrEqual(2);
    expect(r.posture).toBe('Needs attention');                                   // >=1 gap
    expect(r.attestedBy).toBe('tech');
  });
  it('reports gaps/partials when no data at all', () => {
    const r = buildPopiaReport('co-empty', db, 'Empty Co');
    const byArea = Object.fromEntries(r.controls.map((c) => [c.area, c]));
    expect(byArea['Vulnerability & patch management'].status).toBe('gap');       // no scan
    expect(byArea['Endpoint protection & monitoring'].status).toBe('gap');       // no devices
    expect(byArea['Email security & anti-phishing'].status).toBe('gap');        // not integrated is now a gap, not partial
    expect(r.posture).toBe('Needs attention');
  });

  it('downgrades a stale scan with no criticals to partial and notes the staleness', () => {
    const companyId = 'co-stale';
    seedCleanScan(companyId, Date.now() - 100 * 24 * 60 * 60 * 1000);
    const r = buildPopiaReport(companyId, db, 'Stale Co');
    const byArea = Object.fromEntries(r.controls.map((c) => [c.area, c]));
    expect(byArea['Vulnerability & patch management'].status).toBe('partial');
    expect(byArea['Vulnerability & patch management'].evidence).toMatch(/90 days old/);
  });

  it('a clean but stale scan is never Met (vuln AND access downgraded by age alone)', () => {
    const companyId = 'co-stale';
    const scan = { scannedAt: Date.now() - 100 * 24 * 60 * 60 * 1000, source: 'audit_tool', toolVersion: '1', company: 'Stale Co', riskScore: 5, riskLevel: 'LOW', deviceCount: 1, rawSummary: {}, findings: [] };
    db.createSecurityScanWithFindings({ companyId, scan, findings: [], newCount: 0, resolvedCount: 0 });
    const r = buildPopiaReport(companyId, db, 'Stale Co');
    const byArea = Object.fromEntries(r.controls.map((c) => [c.area, c]));
    expect(byArea['Vulnerability & patch management'].status).toBe('partial');
    expect(byArea['Vulnerability & patch management'].status).not.toBe('met');
    expect(byArea['Vulnerability & patch management'].evidence).toMatch(/90 days old/);
    expect(byArea['Access control & network exposure'].status).toBe('partial');
    expect(byArea['Access control & network exposure'].status).not.toBe('met');
  });

  it('awareness training: a session within 12 months is Met with dated evidence', () => {
    const companyId = 'co-tr';
    db.createTrainingSession({ companyId, packId: null, deliveredAt: Date.now() - 30 * 24 * 60 * 60 * 1000, topics: ['phishing', 'MFA'], audienceCount: 14, deliveredBy: 'op@x', notes: '' });
    const r = buildPopiaReport(companyId, db, 'Trained Co');
    const c = r.controls.find((x) => x.area === 'Security-awareness training');
    expect(c.status).toBe('met');
    expect(c.source).toBe('auto');
    expect(c.evidence).toMatch(/Training delivered/);
    expect(c.evidence).toMatch(/phishing, MFA/);
    expect(c.evidence).toMatch(/14 attendees/);
  });
  it('awareness training: a session older than 12 months caps at Partial, dated', () => {
    const companyId = 'co-tr-old';
    db.createTrainingSession({ companyId, packId: null, deliveredAt: Date.now() - 400 * 24 * 60 * 60 * 1000, topics: ['phishing'], audienceCount: 5, deliveredBy: 'op@x', notes: '' });
    // even a true attestation cannot lift stale evidence to Met
    db.upsertComplianceAttestation(companyId, { backupsTested: false, encryptionAtRest: false, mfaEnforced: false, awarenessTraining: true, notes: '' }, 'tech');
    const c = buildPopiaReport(companyId, db, 'Stale Co').controls.find((x) => x.area === 'Security-awareness training');
    expect(c.status).toBe('partial');
    expect(c.evidence).toMatch(/over 12 months ago/);
  });
  it('awareness training: no session falls back to the attestation exactly as before', () => {
    const companyId = 'co-tr-none';
    db.upsertComplianceAttestation(companyId, { backupsTested: false, encryptionAtRest: false, mfaEnforced: false, awarenessTraining: true, notes: '' }, 'tech');
    const c = buildPopiaReport(companyId, db, 'Attested Co').controls.find((x) => x.area === 'Security-awareness training');
    expect(c.status).toBe('met');
    expect(c.source).toBe('attested');
    const c2 = buildPopiaReport('co-tr-neither', db, 'Neither Co').controls.find((x) => x.area === 'Security-awareness training');
    expect(c2.status).toBe('gap');
  });
  it('endpoint control: a recently-reporting device is Met; a stale/offline one is only Partial (M3)', () => {
    const fresh = 'co-ep-fresh';
    db.upsertClient({ id: 'ep-1', name: 'PC1', companyId: fresh, last_seen: Date.now() - 60 * 60 * 1000 }); // 1h ago
    const cFresh = buildPopiaReport(fresh, db, 'Fresh Co').controls.find((x) => x.area === 'Endpoint protection & monitoring');
    expect(cFresh.status).toBe('met');

    const stale = 'co-ep-stale';
    db.upsertClient({ id: 'ep-2', name: 'PC2', companyId: stale, last_seen: Date.now() - 30 * 24 * 60 * 60 * 1000 }); // 30d ago
    const cStale = buildPopiaReport(stale, db, 'Stale Co').controls.find((x) => x.area === 'Endpoint protection & monitoring');
    expect(cStale.status).toBe('partial');
    expect(cStale.status).not.toBe('met');
  });
  it('data retention: a recent pruning run is Met with a dated, scoped claim', () => {
    db.runRetention(Date.now());
    const c = buildPopiaReport('co-ret', db, 'Ret Co').controls.find((x) => x.area === 'Data retention & minimisation');
    expect(c.status).toBe('met');
    expect(c.source).toBe('auto');
    expect(c.evidence).toMatch(/Last pruning run/);
    // The claim must be scoped to the data GREYLINE holds, never the client's own records.
    expect(c.evidence).toMatch(/security monitoring data Greyline holds/i);
    // Windows actually in force, not a vague assurance.
    expect(c.evidence).toMatch(/365 days/);
    // Section 14 stays the client's duty: the report must not imply we discharge it.
    expect(c.recommendation).toMatch(/Section 14/);
  });

  it('data retention: no recorded pruning run cannot read as Met', () => {
    const c = buildPopiaReport('co-ret-none', db, 'No Sweep Co').controls.find((x) => x.area === 'Data retention & minimisation');
    expect(c.status).toBe('partial');
    expect(c.status).not.toBe('met');
    expect(c.evidence).toMatch(/no automated pruning run has been recorded/i);
    // Unconfirmed enforcement must not be stated as active pruning.
    expect(c.evidence).toMatch(/configured to be pruned/i);
    expect(c.evidence).not.toMatch(/holds for this client is pruned automatically/i);
  });

  it('data retention: a pruning run older than 7 days is downgraded to Partial (staleness precedent)', () => {
    db.runRetention(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const c = buildPopiaReport('co-ret-stale', db, 'Stale Sweep Co').controls.find((x) => x.area === 'Data retention & minimisation');
    expect(c.status).toBe('partial');
    expect(c.status).not.toBe('met');
    expect(c.evidence).toMatch(/over 7 days ago/);
  });

  it('data retention: the Met claim never says data is simply deleted after the window', () => {
    db.runRetention(Date.now());
    const c = buildPopiaReport('co-ret-caveat', db, 'Caveat Co').controls.find((x) => x.area === 'Data retention & minimisation');
    // Records tied to an open incident, and the audit log, deliberately outlive the window.
    expect(c.evidence).toMatch(/open incident/i);
    expect(c.evidence).toMatch(/audit log/i);
  });

  it('awareness training: a fresh session with 0 attendees cannot read as Met (L7)', () => {
    const companyId = 'co-tr-zero';
    db.createTrainingSession({ companyId, packId: null, deliveredAt: Date.now() - 10 * 24 * 60 * 60 * 1000, topics: ['phishing'], audienceCount: 0, deliveredBy: 'op@x', notes: '' });
    const c = buildPopiaReport(companyId, db, 'Zero Co').controls.find((x) => x.area === 'Security-awareness training');
    expect(c.status).toBe('partial');
    expect(c.status).not.toBe('met');
  });
});
