import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { mapDefenderAlerts, isTriageCandidate } = require('../security/edr/providers/defender.js');
const fixture = require('../security/edr/__fixtures__/defender-sample.json');

describe('mapDefenderAlerts', () => {
  const alerts = mapDefenderAlerts(fixture);
  const byId = Object.fromEntries(alerts.map((a) => [a.externalId, a]));

  it('maps every fixture alert with an id', () => {
    expect(alerts).toHaveLength(5);
    expect(alerts.every((a) => a.provider === 'defender')).toBe(true);
  });
  it('maps vendor severities: high→CRITICAL, medium→WARNING, informational→INFO', () => {
    expect(byId['da-0002'].severity).toBe('WARNING');    // medium
    expect(byId['da-0003'].severity).toBe('INFO');       // informational
    expect(byId['da-0004'].severity).toBe('CRITICAL');   // high
  });
  it('escalates category ransomware to CRITICAL regardless of vendor severity', () => {
    expect(byId['da-0001'].vendorSeverity).toBe('medium');
    expect(byId['da-0001'].severity).toBe('CRITICAL');
  });
  it('fails alarming: unknown severity → WARNING (never INFO), unknown status → active', () => {
    expect(byId['da-0005'].severity).toBe('WARNING');
    expect(byId['da-0005'].status).toBe('active');
  });
  it('maps status: new/inProgress → active, resolved → resolved', () => {
    expect(byId['da-0001'].status).toBe('active');
    expect(byId['da-0002'].status).toBe('active');
    expect(byId['da-0004'].status).toBe('resolved');
  });
  it('extracts device and user evidence, lowercased; empty strings when absent', () => {
    expect(byId['da-0001'].deviceName).toBe('ws-reception.demo.local');
    expect(byId['da-0001'].deviceIp).toBe('10.0.0.21');
    expect(byId['da-0001'].user).toBe('thandi@democlient.example');
    expect(byId['da-0005'].deviceName).toBe('');
    expect(byId['da-0005'].deviceIp).toBe('');
    expect(byId['da-0005'].user).toBe('');
  });
  it('tolerates a malformed evidence array and a bad date without throwing', () => {
    const [a] = mapDefenderAlerts({ provider: 'defender', alerts: [
      { id: 'x1', title: 't', severity: 'high', status: 'new', createdDateTime: 'not-a-date', evidence: [null, 42, {}] },
    ] });
    expect(a.deviceName).toBe('');
    expect(typeof a.detectedAt).toBe('number');
  });
  it('drops alerts without an id (dedup key) and slices long titles to 300 chars', () => {
    const out = mapDefenderAlerts({ provider: 'defender', alerts: [
      { title: 'no id' },
      { id: 'x2', title: 'A'.repeat(500), severity: 'low', status: 'new' },
    ] });
    expect(out).toHaveLength(1);
    expect(out[0].title).toHaveLength(300);
  });
  it('skips loopback addresses when picking the device IP', () => {
    const [a] = mapDefenderAlerts({ provider: 'defender', alerts: [
      { id: 'x3', title: 't', severity: 'low', status: 'new', evidence: [
        { '@odata.type': '#microsoft.graph.security.deviceEvidence', deviceDnsName: 'WS-X', ipInterfaces: ['127.0.0.1', '::1', '10.0.0.99'] },
      ] },
    ] });
    expect(a.deviceIp).toBe('10.0.0.99');
  });
});

describe('isTriageCandidate', () => {
  it('is true only for active CRITICAL/WARNING alerts', () => {
    expect(isTriageCandidate({ status: 'active', severity: 'CRITICAL' })).toBe(true);
    expect(isTriageCandidate({ status: 'active', severity: 'WARNING' })).toBe(true);
    expect(isTriageCandidate({ status: 'active', severity: 'INFO' })).toBe(false);
    expect(isTriageCandidate({ status: 'resolved', severity: 'CRITICAL' })).toBe(false);
  });
});
