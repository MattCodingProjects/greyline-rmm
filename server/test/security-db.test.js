import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-secdb-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-secdb';
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

const scan = { scannedAt: 1000, source: 'audit_tool', toolVersion: '1.0.0', company: 'Demo Co', riskScore: 90, riskLevel: 'HIGH', deviceCount: 13, rawSummary: {}, findings: [] };
const finding = { fingerprint: 'fp1', severity: 'CRITICAL', category: 'SECURITY', deviceIp: '10.0.0.1', title: 't', message: 'm', recommendation: 'r', cveId: 'CVE-2011-2523', cvss: 10, status: 'open', isNew: true, firstSeenAt: 1000, lastSeenAt: 1000, triage: { action: 'escalate', reason: 'x', confidence: 95, model: 'm' } };

describe('security db helpers', () => {
  it('creates a scan with findings and reads them back company-scoped', () => {
    const { id } = db.createSecurityScanWithFindings({ companyId: 'co-A', scan, findings: [finding], newCount: 1, resolvedCount: 0 });
    const api = db.getSecurityScan(id);
    expect(api.riskLevel).toBe('HIGH');
    expect(api.findings).toHaveLength(1);
    expect(api.findings[0].triageAction).toBe('escalate');
    const prev = db.getLatestScanFindings('co-A');
    expect(prev.map((p) => p.fingerprint)).toEqual(['fp1']);
    expect(db.getLatestScanFindings('co-OTHER')).toEqual([]); // company isolation
  });
  it('updates a finding status', () => {
    const { id } = db.createSecurityScanWithFindings({ companyId: 'co-A', scan, findings: [finding], newCount: 1, resolvedCount: 0 });
    const fid = db.getSecurityScan(id).findings[0].id;
    const updated = db.updateSecurityFindingStatus(fid, 'in_progress');
    expect(updated.status).toBe('in_progress');
    expect(db.updateSecurityFindingStatus('nope', 'resolved')).toBeNull();
  });
});
