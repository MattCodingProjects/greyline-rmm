// server/test/security-ingest.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let db, ingestAuditReport;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-secingest-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-secingest';
  process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  ({ ingestAuditReport } = require('../security/ingest.js'));
});

const demo = {
  client: { company_name: 'Demo Co', audit_date: '2026-07-03T01:59:50.709600' },
  devices: [], flags: [{ severity: 'CRITICAL', category: 'SECURITY', device_ip: '192.168.1.50', message: 'CVE-2011-2523 affects vsftpd', recommendation: 'Replace. (CVSS 10.0)' }],
  summary: { total_devices: 13, risk_level: 'HIGH', risk_score: 90 }, scan_metadata: { tool_version: '1.0.0' },
};
const triageDeps = { model: 'm', llm: async () => JSON.stringify({ action: 'escalate', reason: 't', confidence: 90 }) };

describe('ingestAuditReport', () => {
  it('first scan: all new and triaged', async () => {
    const r = await ingestAuditReport({ raw: demo, companyId: 'co-A', actor: 'tech', db }, { triageDeps });
    expect(r.total).toBe(1); expect(r.newCount).toBe(1); expect(r.resolvedCount).toBe(0);
    const api = db.getSecurityScan(r.scanId);
    expect(api.findings[0].isNew).toBe(true);
    expect(api.findings[0].triageAction).toBe('escalate');
  });
  it('re-ingest: newCount 0 and a non-resolved human status carries forward', async () => {
    const first = await ingestAuditReport({ raw: demo, companyId: 'co-A', actor: 't', db }, { triageDeps });
    const fid = db.getSecurityScan(first.scanId).findings[0].id;
    db.updateSecurityFindingStatus(fid, 'in_progress');
    const second = await ingestAuditReport({ raw: demo, companyId: 'co-A', actor: 't', db }, { triageDeps });
    expect(second.newCount).toBe(0);
    const api = db.getSecurityScan(second.scanId);
    expect(api.findings[0].isNew).toBe(false);
    expect(api.findings[0].status).toBe('in_progress');
  });
  it('re-ingest: a resolved finding STILL detected is reopened, not masked (M11)', async () => {
    const first = await ingestAuditReport({ raw: demo, companyId: 'co-A', actor: 't', db }, { triageDeps });
    const fid = db.getSecurityScan(first.scanId).findings[0].id;
    db.updateSecurityFindingStatus(fid, 'resolved');
    const second = await ingestAuditReport({ raw: demo, companyId: 'co-A', actor: 't', db }, { triageDeps });
    const api = db.getSecurityScan(second.scanId);
    // A live CRITICAL that is still detected can never be presented as remediated.
    expect(api.findings[0].status).toBe('open');
  });
  it('re-ingest: a carried finding escalated to a higher severity is reopened + re-triaged (M11)', async () => {
    const warn = { client: { company_name: 'Demo Co', audit_date: '2026-07-03T00:00:00' }, devices: [],
      flags: [{ severity: 'WARNING', category: 'SECURITY', device_ip: '10.0.0.9', message: 'Outdated OpenSSL library', recommendation: 'Upgrade.' }],
      summary: { total_devices: 1, risk_level: 'LOW', risk_score: 10 }, scan_metadata: { tool_version: '1' } };
    const first = await ingestAuditReport({ raw: warn, companyId: 'co-esc', actor: 't', db }, { triageDeps });
    const fid = db.getSecurityScan(first.scanId).findings[0].id;
    db.updateSecurityFindingStatus(fid, 'ignored');
    // Same device/category/message → same fingerprint, but re-scored CRITICAL.
    const crit = { ...warn, flags: [{ ...warn.flags[0], severity: 'CRITICAL' }] };
    const second = await ingestAuditReport({ raw: crit, companyId: 'co-esc', actor: 't', db }, { triageDeps });
    const f = db.getSecurityScan(second.scanId).findings[0];
    expect(f.status).toBe('open');            // reopened from 'ignored'
    expect(f.triageAction).toBe('escalate');  // re-triaged (stub returns escalate)
  });
  it('does not diff across companies', async () => {
    await ingestAuditReport({ raw: demo, companyId: 'co-A', actor: 't', db }, { triageDeps });
    const b = await ingestAuditReport({ raw: { ...demo, client: { ...demo.client, company_name: 'Other' } }, companyId: 'co-B', actor: 't', db }, { triageDeps });
    expect(b.newCount).toBe(1); expect(b.resolvedCount).toBe(0);
  });
  it('auto-ignores only INFO severity', async () => {
    const ignoreDeps = { model: 'm', llm: async () => JSON.stringify({ action: 'ignore', reason: 'info', confidence: 80 }) };
    const crit = await ingestAuditReport({ raw: demo, companyId: 'co-C', actor: 't', db }, { triageDeps: ignoreDeps });
    expect(db.getSecurityScan(crit.scanId).findings[0].status).toBe('open'); // CRITICAL+ignore stays open
    const infoReport = { ...demo, flags: [{ ...demo.flags[0], severity: 'INFO' }] };
    const info = await ingestAuditReport({ raw: infoReport, companyId: 'co-D', actor: 't', db }, { triageDeps: ignoreDeps });
    expect(db.getSecurityScan(info.scanId).findings[0].status).toBe('ignored');
  });
});
