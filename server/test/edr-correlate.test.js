import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db, correlate, hydrate;
// deps stubs: keep assessment/notify out of these tests
const deps = { queueAssessment: () => {}, notify: () => {} };
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-edrcorr-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  correlate = require('../security/soc/correlate.js');
  hydrate = require('../security/soc/hydrate.js');
});

const edr = (over = {}) => ({
  id: 'row-1', companyId: 'co-A', externalId: 'da-1', title: 'Ransomware behavior detected',
  category: 'ransomware', severity: 'CRITICAL', vendorSeverity: 'medium', status: 'active',
  deviceName: 'ws-1', deviceIp: '10.0.0.21', user: 'thandi@demo.co', detectedAt: Date.now(), provider: 'defender',
  triageClass: 'escalate',
  ...over,
});

describe('edr_alert correlation', () => {
  it('extracts user/ip keys; client key only when a same-company client matches by IP', () => {
    expect(correlate.extractKeys('edr_alert', edr(), db)).toEqual(['user:thandi@demo.co', 'ip:10.0.0.21']);
    const keysNoEvidence = correlate.extractKeys('edr_alert', edr({ user: '', deviceIp: '' }), db);
    expect(keysNoEvidence).toEqual([]);
  });
  it('never matches a client from another company (no cross-tenant key)', () => {
    const co = db.createCompany({ name: 'Other Co' });
    db.upsertClient({ id: 'cl-other', name: 'Reception PC', ip: '10.0.0.21', companyId: co.id });
    const client = db.getClient('cl-other');
    expect(client).toBeTruthy(); // sanity: the client genuinely landed in the store
    // cross-tenant: alert's company (co-A) differs from the client's company → no client key
    const crossKeys = correlate.extractKeys('edr_alert', edr({ companyId: 'co-A' }), db);
    expect(crossKeys).not.toContain(`client:${client.id}`);
    // control: same rig, same-company alert → the key IS emitted, proving the negative
    // assertion above isn't vacuous
    const sameKeys = correlate.extractKeys('edr_alert', edr({ companyId: co.id }), db);
    expect(sameKeys).toContain(`client:${client.id}`);
  });
  it('emits a client key when a same-company client matches by IP', () => {
    const co = db.createCompany({ name: 'Acme' });
    db.upsertClient({ id: 'cl-same', name: 'Reception PC', ip: '10.0.0.21', companyId: co.id });
    const keys = correlate.extractKeys('edr_alert', edr({ companyId: co.id }), db);
    expect(keys).toContain('client:cl-same');
    expect(keys).toContain('user:thandi@demo.co');
    expect(keys).toContain('ip:10.0.0.21');
  });
  it('opens an incident for an active CRITICAL alert; never for a resolved one', () => {
    const co = db.createCompany({ name: 'Acme' });
    const opened = correlate.recordSignal({ kind: 'edr_alert', record: edr({ companyId: co.id }), db }, deps);
    expect(opened?.created).toBe(true);
    const res = correlate.recordSignal({ kind: 'edr_alert', record: edr({ id: 'row-2', externalId: 'da-9', companyId: co.id, status: 'resolved', user: 'other@x', deviceIp: '' }), db }, deps);
    expect(res).toBeNull();
  });
  it('opens an active WARNING alert deterministically even when the LLM classed it notable (H1/H2 floor)', () => {
    const co = db.createCompany({ name: 'Acme' });
    // Distinct user + no IP so it opens standalone rather than correlating with the default rig.
    const w = edr({ id: 'row-3', externalId: 'da-3', companyId: co.id, severity: 'WARNING', triageClass: 'notable', user: 'warn@demo.co', deviceIp: '' });
    // A degraded LLM (fallback 'notable') or an attacker-authored title cannot
    // suppress an active WARNING: severity is derived, not LLM-controlled.
    expect(correlate.recordSignal({ kind: 'edr_alert', record: w, db }, deps)?.created).toBe(true);
    // a RESOLVED WARNING is still inert
    const resolved = edr({ id: 'row-3b', externalId: 'da-3b', companyId: co.id, severity: 'WARNING', triageClass: 'notable', status: 'resolved', user: 'warn2@demo.co', deviceIp: '' });
    expect(correlate.recordSignal({ kind: 'edr_alert', record: resolved, db }, deps)).toBeNull();
    // a second active WARNING on the same user key ATTACHES rather than opening anew
    const r = correlate.recordSignal({ kind: 'edr_alert', record: edr({ id: 'row-5', externalId: 'da-5', companyId: co.id, severity: 'WARNING', triageClass: 'notable', user: 'warn@demo.co', deviceIp: '' }), db }, deps);
    expect(r?.created).toBe(false);
  });
  it('merges a delivered phish and an EDR alert on the same user into ONE incident', () => {
    const co = db.createCompany({ name: 'Acme' });
    const email = { id: 'em-1', companyId: co.id, recipient: 'Thandi@demo.co', type: 'phishing', severity: 'CRITICAL', action: 'delivered', triageClass: 'escalate', detectedAt: Date.now() };
    const first = correlate.recordSignal({ kind: 'email_threat', record: email, db }, deps);
    const second = correlate.recordSignal({ kind: 'edr_alert', record: edr({ companyId: co.id }), db }, deps);
    expect(second.incidentId).toBe(first.incidentId);
    expect(second.created).toBe(false);
  });
  it('same user string in two companies → two incidents (tenant isolation)', () => {
    const a = db.createCompany({ name: 'A' }); const b = db.createCompany({ name: 'B' });
    const r1 = correlate.recordSignal({ kind: 'edr_alert', record: edr({ companyId: a.id }), db }, deps);
    const r2 = correlate.recordSignal({ kind: 'edr_alert', record: edr({ id: 'row-6', externalId: 'da-6', companyId: b.id }), db }, deps);
    expect(r1.created).toBe(true);
    expect(r2.created).toBe(true);
    expect(r1.incidentId).not.toBe(r2.incidentId);
  });
  it('builds a device-anchored title and uses detectedAt as the signal time', () => {
    expect(correlate.buildTitle('edr_alert', edr(), db)).toBe('Ransomware behavior detected — ws-1');
    expect(correlate.buildTitle('edr_alert', edr({ deviceName: '', user: 'u@x' }), db)).toBe('Ransomware behavior detected — u@x');
  });
  it('counts edr_alert signals in the incident API signalCounts (M7)', () => {
    const co = db.createCompany({ name: 'Acme' });
    correlate.recordSignal({ kind: 'edr_alert', record: edr({ companyId: co.id }), db }, deps);
    const incident = db.listIncidents({ companyIds: [co.id] })[0];
    const api = db._incidentToApi(incident);
    expect(api.signalCounts.edr_alert).toBe(1);
  });
  it('hydrates an edr_alert signal ref for the incident detail view', () => {
    const co = db.createCompany({ name: 'Acme' });
    const { rows } = db.createEdrAlerts({ companyId: co.id, alerts: [{ externalId: 'da-1', title: 'Ransomware behavior detected', category: 'ransomware', severity: 'CRITICAL', vendorSeverity: 'medium', status: 'active', deviceName: 'ws-1', deviceIp: '10.0.0.21', user: 'thandi@demo.co', detectedAt: 123, provider: 'defender', triage: null }] });
    correlate.recordSignal({ kind: 'edr_alert', record: rows[0], db }, deps);
    const incident = db.listIncidents({ companyIds: [co.id] })[0];
    const [sig] = hydrate.hydrateSignalRefs(incident, db);
    expect(sig.missing).toBe(false);
    expect(sig.title).toBe('Ransomware behavior detected — ws-1');
    expect(sig.link).toBe(`/customers/${co.id}`);
  });
});
