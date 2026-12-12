import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, buildReportData;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-secrep-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  ({ buildReportData } = require('../security/reportData.js'));
});

const scan = { scannedAt: 1000, source: 'audit_tool', toolVersion: '1', company: 'Demo Co', riskScore: 90, riskLevel: 'HIGH', deviceCount: 13, rawSummary: {}, findings: [] };
const f = (sev) => ({ fingerprint: 'fp' + sev, severity: sev, category: 'SECURITY', deviceIp: null, title: 't', message: 'm', recommendation: 'r', cveId: null, cvss: null, status: 'open', isNew: true, firstSeenAt: 1000, lastSeenAt: 1000, triage: null });

describe('buildReportData', () => {
  it('assembles counts', () => {
    const { id } = db.createSecurityScanWithFindings({ companyId: 'co', scan, findings: [f('CRITICAL'), f('WARNING'), f('INFO')], newCount: 3, resolvedCount: 0 });
    const rep = buildReportData(id, db);
    expect(rep.company).toBe('Demo Co');
    expect(rep.counts).toEqual({ critical: 1, warning: 1, info: 1 });
    expect(rep.findings).toHaveLength(3);
  });
  it('returns null for unknown scan', () => { expect(buildReportData('nope', db)).toBeNull(); });
});
