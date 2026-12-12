import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parseAuditReport, AuditSchemaError } = require('../security/auditSchema.js');

const demo = {
  client: { company_name: 'Demo Co', audit_date: '2026-07-03T01:59:50.709600' },
  devices: [], flags: [{ severity: 'CRITICAL', category: 'SECURITY', device_ip: '10.0.0.1',
    message: 'CVE-2011-2523 affects vsftpd', recommendation: 'Replace. (CVSS 10.0)' }],
  summary: { total_devices: 13, risk_level: 'HIGH', risk_score: 90 },
  scan_metadata: { tool_version: '1.0.0' },
};

describe('parseAuditReport', () => {
  it('parses and defaults optional fields', () => {
    const r = parseAuditReport(demo);
    expect(r.client.company_name).toBe('Demo Co');
    expect(r.summary.risk_level).toBe('HIGH');
    expect(r.flags[0].recommendation).toBe('Replace. (CVSS 10.0)');
    expect(r.flags[0].device_ip).toBe('10.0.0.1');
  });
  it('defaults device_ip to null and recommendation to empty when omitted', () => {
    const r = parseAuditReport({ ...demo, flags: [{ severity: 'INFO', category: 'INVENTORY', message: 'm' }] });
    expect(r.flags[0].device_ip).toBeNull();
    expect(r.flags[0].recommendation).toBe('');
  });
  it('throws AuditSchemaError on missing company_name', () => {
    expect(() => parseAuditReport({ ...demo, client: { audit_date: demo.client.audit_date } })).toThrow(AuditSchemaError);
  });
  it('throws AuditSchemaError on unparseable audit_date', () => {
    expect(() => parseAuditReport({ ...demo, client: { company_name: 'X', audit_date: 'not-a-date' } })).toThrow(AuditSchemaError);
  });
  it('throws AuditSchemaError on bad severity', () => {
    const bad = { ...demo, flags: [{ severity: 'NOPE', category: 'X', message: 'm' }] };
    expect(() => parseAuditReport(bad)).toThrow(AuditSchemaError);
  });
  it('caps flags at 500', () => {
    const many = { ...demo, flags: Array.from({ length: 501 }, () => demo.flags[0]) };
    expect(() => parseAuditReport(many)).toThrow(AuditSchemaError);
  });
});
