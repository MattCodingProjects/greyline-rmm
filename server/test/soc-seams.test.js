// server/test/soc-seams.test.js — proves the three write-points feed the engine.
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-socseam-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  process.env.LLM_API_KEY = '';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../security/ingest.js')];
  delete require.cache[require.resolve('../security/email/ingest.js')];
  delete require.cache[require.resolve('../security/soc/correlate.js')];
  db = require('../db.js');
});

const socDeps = { queueAssessment: () => {}, notify: () => {} };

describe('vuln ingest seam', () => {
  const demo = {
    client: { company_name: 'Demo Co', audit_date: '2026-07-03T01:59:50.709600' },
    devices: [], flags: [{ severity: 'CRITICAL', category: 'SECURITY', device_ip: '192.168.1.50', message: 'CVE-2011-2523 affects vsftpd', recommendation: 'Replace. (CVSS 10.0)' }],
    summary: { total_devices: 13, risk_level: 'HIGH', risk_score: 90 }, scan_metadata: { tool_version: '1.0.0' },
  };
  const triageDeps = { model: 'm', llm: async () => JSON.stringify({ action: 'escalate', reason: 't', confidence: 90 }) };

  it('new CRITICAL finding opens an incident; re-ingest (carried) does not duplicate', async () => {
    const { ingestAuditReport } = require('../security/ingest.js');
    await ingestAuditReport({ raw: demo, companyId: 'co-A', actor: 't', db }, { triageDeps, socDeps });
    let incidents = db.listIncidents({ statuses: ['open'] });
    expect(incidents).toHaveLength(1);
    expect(incidents[0].signalCounts.vuln_finding).toBe(1);
    await ingestAuditReport({ raw: demo, companyId: 'co-A', actor: 't', db }, { triageDeps, socDeps });
    incidents = db.listIncidents({ statuses: ['open'] });
    expect(incidents).toHaveLength(1); // carried finding never re-enters
    expect(db.getIncidentById(incidents[0].id).signalRefs).toHaveLength(1);
  });
});

describe('email ingest seam', () => {
  it('every stored delivered/escalate event has an incident; same recipient correlates', async () => {
    const { ingestEmailEvents } = require('../security/email/ingest.js');
    const fixture = require('../security/email/__fixtures__/m365-sample.json');
    const triageDeps = { model: 'm', llm: async () => JSON.stringify({ class: 'escalate', reason: 'r', confidence: 90 }) };
    await ingestEmailEvents({ rawPayload: fixture, companyId: 'co-A', actor: 't', db }, { triageDeps, socDeps });
    const rows = db.listEmailEvents('co-A', { limit: 1000 });
    const opening = rows.filter((r) => r.action === 'delivered' || r.triageClass === 'escalate');
    expect(opening.length).toBeGreaterThan(0);
    for (const r of opening) expect(db.findIncidentBySignalRef('email_threat', r.id)).toBeTruthy();
    // same-recipient events share one incident
    const byRecipient = new Map();
    for (const r of opening) {
      const inc = db.findIncidentBySignalRef('email_threat', r.id);
      const key = r.recipient.toLowerCase();
      if (byRecipient.has(key)) expect(inc.id).toBe(byRecipient.get(key));
      else byRecipient.set(key, inc.id);
    }
  });
});

describe('endpoint alert seam (socket path is wired in index.js)', () => {
  it('index.js contains recordSignal calls at every insertAlert site', () => {
    // Cheap structural guard: the socket handler can't be invoked without a
    // live socket; the full path is covered by soc-socket.e2e below. This
    // pins the seam so a refactor can't silently drop it.
    const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    const inserts = (src.match(/db\.insertAlert\(/g) || []).length;
    const records = (src.match(/recordSignal\(\{ kind: 'endpoint_alert'/g) || []).length;
    expect(inserts).toBeGreaterThan(0);
    expect(records).toBe(inserts);
  });
});
