// server/test/soc-hydrate.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db, hydrate;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-sochyd-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../security/soc/hydrate.js')];
  db = require('../db.js');
  ({ hydrateSignalRefs: hydrate } = require('../security/soc/hydrate.js'));
});

describe('hydrateSignalRefs', () => {
  it('hydrates each kind into a display shape with links, chronological', () => {
    db.upsertClient({ id: 'c1', name: 'LAPTOP-1', companyId: 'co-A' });
    const alert = db.insertAlert({ client_id: 'c1', severity: 'CRITICAL', category: 'ransomware', kind: 'ransomware_canary', detail: 'canary hit', timestamp: 111 });
    const { rows } = db.createEmailEvents({ companyId: 'co-A', events: [{ externalId: 'x', type: 'phishing', severity: 'WARNING', sender: 'a@b', recipient: 'j@co', subject: 'pay now', action: 'delivered', detectedAt: 222, provider: 'm365', triage: null }] });
    const scan = db.createSecurityScanWithFindings({
      companyId: 'co-A',
      scan: { company: 'A', source: 'audit-tool', scannedAt: 333, riskScore: 10, riskLevel: 'LOW', deviceCount: 1, rawSummary: {} },
      findings: [{ fingerprint: 'fp', severity: 'CRITICAL', category: 'SEC', deviceIp: '10.0.0.5', title: 'CVE-X', message: 'bad', recommendation: 'fix', cveId: 'CVE-X', cvss: 9, status: 'open', isNew: true, firstSeenAt: 333, lastSeenAt: 333, triage: null }],
      newCount: 1, resolvedCount: 0,
    });
    const findingId = db.getSecurityScan(scan.id).findings[0].id;
    const incident = {
      companyId: 'co-A',
      signalRefs: [
        { kind: 'endpoint_alert', refId: alert.id, addedAt: 3 },
        { kind: 'email_threat', refId: rows[0].id, addedAt: 1 },
        { kind: 'vuln_finding', refId: findingId, addedAt: 2 },
      ],
    };
    const out = hydrate(incident, db);
    expect(out.map((s) => s.kind)).toEqual(['email_threat', 'vuln_finding', 'endpoint_alert']); // by addedAt
    const [em, vf, ea] = out;
    expect(em).toMatchObject({ missing: false, severity: 'WARNING', occurredAt: 222, link: '/security/email/digest/co-A' });
    expect(em.detail).toContain('a@b');
    expect(vf).toMatchObject({ missing: false, severity: 'CRITICAL', title: 'CVE-X', link: `/security/scans/${scan.id}` });
    expect(ea).toMatchObject({ missing: false, severity: 'CRITICAL', occurredAt: 111, link: `/alerts/${alert.id}` });
    expect(ea.title).toContain('ransomware_canary');
  });

  it('marks vanished source rows missing instead of throwing', () => {
    const out = hydrate({ companyId: 'co-A', signalRefs: [{ kind: 'endpoint_alert', refId: 999, addedAt: 1 }] }, db);
    expect(out[0]).toMatchObject({ missing: true, refId: 999 });
  });
});
