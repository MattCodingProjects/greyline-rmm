import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

let app, db, adminCookie, opCookie, coA, coB;
const demo = {
  client: { company_name: 'Acme', audit_date: '2026-07-03T01:59:50.709600' },
  devices: [], flags: [{ severity: 'CRITICAL', category: 'SECURITY', device_ip: '10.0.0.1', message: 'CVE-2011-2523 affects vsftpd', recommendation: 'Replace. (CVSS 10.0)' }],
  summary: { total_devices: 1, risk_level: 'HIGH', risk_score: 90 }, scan_metadata: { tool_version: '1.0.0' },
};

beforeAll(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-secroute-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json');
  process.env.DB_KEY = 'test-db-key-secroute'; process.env.AGENT_KEY = 'test-agent-key'; process.env.NODE_ENV = 'test';
  process.env.LLM_API_KEY = ''; // triage will degrade to escalate (never throws) — fine for route tests
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../auth.js')];
  db = require('../db.js');
  const { hashPassword } = require('../auth.js');
  coA = db.createCompany({ name: 'Acme' });
  coB = db.createCompany({ name: 'Beta' });
  db.createUser({ email: 'admin@x.com', passwordHash: await hashPassword('correct-horse-admin1'), role: 'admin' });
  db.createUser({ email: 'op@x.com', passwordHash: await hashPassword('correct-horse-oper11'), role: 'operator', companyIds: [coA.id] });
  delete require.cache[require.resolve('../index.js')];
  ({ app } = require('../index.js'));
  adminCookie = (await request(app).post('/api/auth/login').send({ email: 'admin@x.com', password: 'correct-horse-admin1' })).headers['set-cookie'][0];
  opCookie = (await request(app).post('/api/auth/login').send({ email: 'op@x.com', password: 'correct-horse-oper11' })).headers['set-cookie'][0];
});

describe('security routes', () => {
  it('requires auth', async () => {
    expect((await request(app).get('/api/security/scans?companyId=' + coA.id)).status).toBe(401);
  });
  it('ingests a scan for an allowed company (201) and rejects a malformed report (422)', async () => {
    const ok = await request(app).post('/api/security/scans').set('Cookie', adminCookie).send({ companyId: coA.id, report: demo });
    expect(ok.status).toBe(201);
    expect(ok.body.newCount).toBe(1);
    const bad = await request(app).post('/api/security/scans').set('Cookie', adminCookie).send({ companyId: coA.id, report: { client: {} } });
    expect(bad.status).toBe(422);
  });
  it('scopes list + detail + report + patch by company (operator cannot see company B via ANY route)', async () => {
    const bIngest = await request(app).post('/api/security/scans').set('Cookie', adminCookie).send({ companyId: coB.id, report: { ...demo, client: { ...demo.client, company_name: 'Beta' } } });
    const bScanId = bIngest.body.scanId;
    const bScan = await request(app).get('/api/security/scans/' + bScanId).set('Cookie', adminCookie);
    const bFindingId = bScan.body.findings[0].id;
    expect((await request(app).get('/api/security/scans?companyId=' + coB.id).set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).get('/api/security/scans/' + bScanId).set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).get('/api/security/scans/' + bScanId + '/report').set('Cookie', opCookie)).status).toBe(404);
    expect((await request(app).patch('/api/security/findings/' + bFindingId).set('Cookie', opCookie).send({ status: 'resolved' })).status).toBe(404);
    const adminList = await request(app).get('/api/security/scans?companyId=' + coA.id).set('Cookie', adminCookie);
    expect(adminList.status).toBe(200);
    expect(Array.isArray(adminList.body)).toBe(true);
  });
  it('accepts a realistically large report (>10kb) — not blocked by the body limit', async () => {
    const bigFlags = Array.from({ length: 200 }, (_, i) => ({
      severity: 'WARNING', category: 'SECURITY', device_ip: '10.0.0.' + (i % 254),
      message: 'Finding number ' + i + ' with a reasonably long descriptive message to add bulk '.repeat(3),
      recommendation: 'Remediate finding ' + i + ' by applying the relevant patch or configuration change. (CVSS 5.3)',
    }));
    const bigReport = { ...demo, flags: bigFlags, summary: { ...demo.summary, total_flags: 200 } };
    const res = await request(app).post('/api/security/scans').set('Cookie', adminCookie).send({ companyId: coA.id, report: bigReport });
    expect(res.status).toBe(201);
    expect(res.body.total).toBe(200);
  });
  it('rejects ingest for a non-existent company', async () => {
    const res = await request(app).post('/api/security/scans').set('Cookie', adminCookie).send({ companyId: 'does-not-exist', report: demo });
    expect(res.status).toBe(404);
  });
  it('patches a finding status and 404s unknown', async () => {
    const ing = await request(app).post('/api/security/scans').set('Cookie', adminCookie).send({ companyId: coA.id, report: demo });
    const scan = await request(app).get('/api/security/scans/' + ing.body.scanId).set('Cookie', adminCookie);
    const fid = scan.body.findings[0].id;
    const patched = await request(app).patch('/api/security/findings/' + fid).set('Cookie', adminCookie).send({ status: 'in_progress' });
    expect(patched.status).toBe(200);
    expect(patched.body.status).toBe('in_progress');
    expect((await request(app).patch('/api/security/findings/nope').set('Cookie', adminCookie).send({ status: 'resolved' })).status).toBe(404);
  });
});
