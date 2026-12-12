import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { normalizeAuditReport } = require('../security/normalize.js');

const demo = {
  client: { company_name: 'Demo Co', audit_date: '2026-07-03T01:59:50.709600' },
  devices: [], flags: [{ severity: 'CRITICAL', category: 'SECURITY', device_ip: '192.168.1.50',
    message: 'CVE-2011-2523 (backdoored vsftpd 2.3.4 build) affects vsftpd 2.3.4 on APP-LEGACY-01:21',
    recommendation: 'Replace. (CVSS 10.0)' }],
  summary: { total_devices: 13, risk_level: 'HIGH', risk_score: 90 },
  scan_metadata: { tool_version: '1.0.0' },
};

describe('normalizeAuditReport', () => {
  it('maps metadata and findings with epoch-ms scannedAt', () => {
    const scan = normalizeAuditReport(demo);
    expect(scan.company).toBe('Demo Co');
    expect(scan.source).toBe('audit_tool');
    expect(scan.riskLevel).toBe('HIGH');
    expect(typeof scan.scannedAt).toBe('number');
    expect(scan.findings).toHaveLength(1);
    expect(scan.findings[0].cveId).toBe('CVE-2011-2523');
    expect(scan.findings[0].cvss).toBe(10.0);
    expect(scan.findings[0].fingerprint).toMatch(/^[a-f0-9]{64}$/);
  });
  it('rejects a future-dated audit_date (L3 baseline-poisoning guard)', () => {
    const future = { ...demo, client: { ...demo.client, audit_date: '2035-01-01T00:00:00' } };
    expect(() => normalizeAuditReport(future)).toThrow(/future/i);
  });
  it('dedupes findings that share a fingerprint (L4)', () => {
    const dup = {
      ...demo,
      flags: [
        { severity: 'WARNING', category: 'EMAIL', device_ip: null, message: 'DMARC not enforced', recommendation: 'r' },
        { severity: 'WARNING', category: 'EMAIL', device_ip: null, message: 'DMARC not enforced', recommendation: 'r' },
      ],
    };
    const scan = normalizeAuditReport(dup);
    expect(scan.findings).toHaveLength(1); // collapsed — no double-count vs newCount
  });
  it('ignores an embedded scan timestamp when fingerprinting (L2 stability)', () => {
    const a = normalizeAuditReport({ ...demo, flags: [{ severity: 'INFO', category: 'X', device_ip: '10.0.0.1', message: 'seen 2026-07-01T00:00:00', recommendation: 'r' }] });
    const b = normalizeAuditReport({ ...demo, flags: [{ severity: 'INFO', category: 'X', device_ip: '10.0.0.1', message: 'seen 2026-07-22T00:00:00', recommendation: 'r' }] });
    expect(a.findings[0].fingerprint).toBe(b.findings[0].fingerprint);
  });
});
