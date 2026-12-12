// server/test/soc-correlate.test.js
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db, soc;
const noDeps = { queueAssessment: () => {}, notify: () => {} };
const NOW = Date.now();

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-soccorr-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  delete require.cache[require.resolve('../security/soc/correlate.js')];
  db = require('../db.js');
  soc = require('../security/soc/correlate.js');
  db.upsertClient({ id: 'c1', name: 'LAPTOP-1', ip: '10.0.0.5', companyId: 'co-A' });
});

const endpointAlert = (over = {}) => ({ id: 1, client_id: 'c1', severity: 'CRITICAL', category: 'ransomware', kind: 'ransomware_canary', detail: 'canary tripped', timestamp: NOW - 60_000, ...over });
const emailEvent = (over = {}) => ({ id: 'e1', companyId: 'co-A', externalId: 'x1', type: 'phishing', severity: 'WARNING', sender: 'evil@x', recipient: 'Jane@Co.za', subject: 'urgent', action: 'delivered', triageClass: 'escalate', detectedAt: NOW - 30_000, ...over });
const vulnFinding = (over = {}) => ({ id: 'f1', companyId: 'co-A', scanId: 's1', severity: 'CRITICAL', deviceIp: '10.0.0.5', title: 'vsftpd CVE', triageAction: 'escalate', isNew: true, ...over });

describe('extractKeys / isOpeningSignal / signalSeverity', () => {
  it('extracts keys per kind, lowercasing email users and resolving device IPs to clients', () => {
    expect(soc.extractKeys('endpoint_alert', endpointAlert(), db)).toEqual(['client:c1']);
    expect(soc.extractKeys('email_threat', emailEvent(), db)).toEqual(['user:jane@co.za']);
    expect(soc.extractKeys('vuln_finding', vulnFinding(), db)).toEqual(['ip:10.0.0.5', 'client:c1']);
    expect(soc.extractKeys('vuln_finding', vulnFinding({ deviceIp: '10.9.9.9' }), db)).toEqual(['ip:10.9.9.9']); // no client match
  });
  it('company-scopes the IP→client resolution so a finding cannot attach another company\'s client key', () => {
    db.upsertClient({ id: 'c1b', name: 'OTHER', ip: '10.0.0.5', companyId: 'co-B' });
    expect(soc.extractKeys('vuln_finding', vulnFinding(), db)).toEqual(['ip:10.0.0.5', 'client:c1']);
    expect(soc.extractKeys('vuln_finding', vulnFinding({ companyId: 'co-B' }), db)).toEqual(['ip:10.0.0.5', 'client:c1b']);
  });
  it('classifies opening signals', () => {
    expect(soc.isOpeningSignal('endpoint_alert', endpointAlert())).toBe(true);
    expect(soc.isOpeningSignal('endpoint_alert', endpointAlert({ severity: 'INFO' }))).toBe(false);
    expect(soc.isOpeningSignal('email_threat', emailEvent({ triageClass: 'notable', action: 'blocked' }))).toBe(false);
    expect(soc.isOpeningSignal('email_threat', emailEvent({ triageClass: 'notable', action: 'delivered' }))).toBe(true); // delivered floor
    expect(soc.isOpeningSignal('email_threat', emailEvent({ triageClass: 'escalate', action: 'blocked' }))).toBe(true);
    expect(soc.isOpeningSignal('vuln_finding', vulnFinding({ severity: 'WARNING', triageAction: 'auto_fix' }))).toBe(false);
    expect(soc.isOpeningSignal('vuln_finding', vulnFinding({ severity: 'WARNING', triageAction: 'escalate' }))).toBe(true);
    expect(soc.isOpeningSignal('vuln_finding', vulnFinding({ triageAction: null }))).toBe(true); // CRITICAL alone opens
  });
});

describe('recordSignal', () => {
  it('opens an incident for an opening signal and returns created', () => {
    const r = soc.recordSignal({ kind: 'endpoint_alert', record: endpointAlert(), db }, noDeps);
    expect(r.created).toBe(true);
    const inc = db.getIncidentById(r.incidentId);
    expect(inc.companyId).toBe('co-A');
    expect(inc.severity).toBe('CRITICAL');
    expect(inc.correlationKeys).toContain('client:c1');
  });

  it('joins a signal sharing a key instead of opening a second incident (cross-feed)', () => {
    const a = soc.recordSignal({ kind: 'endpoint_alert', record: endpointAlert(), db }, noDeps);
    const b = soc.recordSignal({ kind: 'vuln_finding', record: vulnFinding(), db }, noDeps);
    expect(b.incidentId).toBe(a.incidentId);
    expect(b.created).toBe(false);
    expect(db.getIncidentById(a.incidentId).signalRefs).toHaveLength(2);
  });

  it('a non-opening signal joins but never opens', () => {
    const joinOnly = { kind: 'endpoint_alert', record: endpointAlert({ id: 9, severity: 'INFO' }), db };
    expect(soc.recordSignal(joinOnly, noDeps)).toBeNull(); // nothing to join
    const a = soc.recordSignal({ kind: 'endpoint_alert', record: endpointAlert(), db }, noDeps);
    const r = soc.recordSignal(joinOnly, noDeps);
    expect(r.incidentId).toBe(a.incidentId); // joins now
  });

  it('is idempotent per (kind, refId)', () => {
    soc.recordSignal({ kind: 'endpoint_alert', record: endpointAlert(), db }, noDeps);
    expect(soc.recordSignal({ kind: 'endpoint_alert', record: endpointAlert(), db }, noDeps)).toBeNull();
    expect(db.listIncidents({})).toHaveLength(1);
  });

  it('carried-forward vuln findings never enter', () => {
    expect(soc.recordSignal({ kind: 'vuln_finding', record: vulnFinding({ isNew: false }), db }, noDeps)).toBeNull();
  });

  it('never correlates across companies even with identical keys', () => {
    db.upsertClient({ id: 'c1b', name: 'OTHER', ip: '10.0.0.5', companyId: 'co-B' });
    const a = soc.recordSignal({ kind: 'email_threat', record: emailEvent(), db }, noDeps);
    const b = soc.recordSignal({ kind: 'email_threat', record: emailEvent({ id: 'e2', companyId: 'co-B' }), db }, noDeps);
    expect(b.incidentId).not.toBe(a.incidentId);
    expect(db.getIncidentById(a.incidentId).companyId).toBe('co-A');
    expect(db.getIncidentById(b.incidentId).companyId).toBe('co-B');
  });

  it('respects the 24h window and links recurrences to resolved incidents', () => {
    const t0 = 1_000_000_000_000;
    const a = soc.recordSignal({ kind: 'endpoint_alert', record: endpointAlert({ timestamp: t0 }), db }, { ...noDeps, now: () => t0 });
    db.updateIncidentStatus(a.incidentId, 'resolved', 'op', '');
    const later = t0 + 25 * 60 * 60 * 1000;
    const b = soc.recordSignal({ kind: 'endpoint_alert', record: endpointAlert({ id: 2, timestamp: later }), db }, { ...noDeps, now: () => later });
    expect(b.created).toBe(true);
    expect(db.getIncidentById(b.incidentId).relatedIncidentId).toBe(a.incidentId);
  });

  it('stale open incidents outside the window do not absorb new signals', () => {
    const t0 = 1_000_000_000_000;
    const a = soc.recordSignal({ kind: 'endpoint_alert', record: endpointAlert({ timestamp: t0 }), db }, { ...noDeps, now: () => t0 });
    const later = t0 + 25 * 60 * 60 * 1000;
    const b = soc.recordSignal({ kind: 'endpoint_alert', record: endpointAlert({ id: 2, timestamp: later }), db }, { ...noDeps, now: () => later });
    expect(b.incidentId).not.toBe(a.incidentId);
  });

  it('skips endpoint alerts for clients with no company', () => {
    db.upsertClient({ id: 'c-orphan', name: 'ORPHAN' });
    expect(soc.recordSignal({ kind: 'endpoint_alert', record: endpointAlert({ id: 5, client_id: 'c-orphan' }), db }, noDeps)).toBeNull();
  });

  it('calls queueAssessment and notify on create; notify with escalated trigger on escalation-join', () => {
    const queueAssessment = vi.fn(); const notify = vi.fn();
    const a = soc.recordSignal({ kind: 'email_threat', record: emailEvent({ severity: 'WARNING' }), db }, { queueAssessment, notify });
    expect(queueAssessment).toHaveBeenCalledWith(a.incidentId);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ id: a.incidentId }), db, 'opened');
    soc.recordSignal({ kind: 'email_threat', record: emailEvent({ id: 'e9', severity: 'CRITICAL' }), db }, { queueAssessment, notify });
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ id: a.incidentId, severity: 'CRITICAL' }), db, 'escalated');
  });

  it('NEVER throws: a poisoned record audits incident_error and returns null', () => {
    const spy = vi.spyOn(db, 'appendAuditEvent');
    const r = soc.recordSignal({ kind: 'endpoint_alert', record: null, db }, noDeps);
    expect(r).toBeNull();
    expect(spy).toHaveBeenCalledWith('incident_error', 'system', expect.anything());
  });
});

const edrAlert = (over = {}) => ({ id: 'x1', companyId: 'co-A', externalId: 'da-1', title: 'Suspicious login', category: 'suspiciousActivity', severity: 'WARNING', status: 'active', user: 'jane@co.za', deviceIp: '', detectedAt: NOW - 30_000, triageClass: null, ...over });

describe('recordSignal on an already-linked signal', () => {
  it('raises the linked incident when the signal severity has risen', () => {
    const a = edrAlert();
    const first = soc.recordSignal({ kind: 'edr_alert', record: a, db }, noDeps);
    expect(db.getIncidentById(first.incidentId).severity).toBe('WARNING');
    const res = soc.recordSignal({ kind: 'edr_alert', record: { ...a, severity: 'CRITICAL' }, db }, noDeps);
    expect(res).toMatchObject({ incidentId: first.incidentId, created: false, escalated: true });
    expect(db.getIncidentById(first.incidentId).severity).toBe('CRITICAL');
    expect(db.getIncidentById(first.incidentId).signalRefs).toHaveLength(1); // ref not duplicated
  });
  it('stays a no-op at the same or a lower severity', () => {
    const a = edrAlert({ severity: 'CRITICAL' });
    const first = soc.recordSignal({ kind: 'edr_alert', record: a, db }, noDeps);
    expect(soc.recordSignal({ kind: 'edr_alert', record: a, db }, noDeps)).toBeNull();
    expect(soc.recordSignal({ kind: 'edr_alert', record: { ...a, severity: 'WARNING' }, db }, noDeps)).toBeNull();
    expect(db.getIncidentById(first.incidentId).severity).toBe('CRITICAL');
  });
  it('never re-ranks a resolved incident', () => {
    const a = edrAlert();
    const first = soc.recordSignal({ kind: 'edr_alert', record: a, db }, noDeps);
    db.updateIncidentStatus(first.incidentId, 'resolved', 'operator@greyline', 'handled');
    expect(soc.recordSignal({ kind: 'edr_alert', record: { ...a, severity: 'CRITICAL' }, db }, noDeps)).toBeNull();
    expect(db.getIncidentById(first.incidentId).severity).toBe('WARNING');
  });
  it('notifies and re-queues assessment on a real escalation, and audits it', () => {
    const notify = vi.fn(); const queueAssessment = vi.fn();
    const a = edrAlert();
    const first = soc.recordSignal({ kind: 'edr_alert', record: a, db }, { notify, queueAssessment });
    notify.mockClear(); queueAssessment.mockClear();
    soc.recordSignal({ kind: 'edr_alert', record: { ...a, severity: 'CRITICAL' }, db }, { notify, queueAssessment });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][2]).toBe('escalated');
    expect(queueAssessment).toHaveBeenCalledWith(first.incidentId);
    const ev = db.getAuditChain().find((e) => e.type === 'incident_severity_raised');
    expect(ev.payload).toMatchObject({ incidentId: first.incidentId, kind: 'edr_alert', severity: 'CRITICAL' });
  });
  it('does not notify when the raise does not reach CRITICAL', () => {
    const notify = vi.fn();
    const a = edrAlert({ severity: 'INFO', triageClass: 'escalate' });
    soc.recordSignal({ kind: 'edr_alert', record: a, db }, { notify, queueAssessment: () => {} });
    notify.mockClear();
    soc.recordSignal({ kind: 'edr_alert', record: { ...a, severity: 'WARNING' }, db }, { notify, queueAssessment: () => {} });
    expect(notify).not.toHaveBeenCalled();
  });
  it('leaves the other three signal kinds as no-ops when re-recorded', () => {
    // The other feeds call recordSignal exactly once per record at creation, so
    // none can reach the escalation branch. Assert it rather than assume it.
    for (const [kind, rec] of [['endpoint_alert', endpointAlert()], ['email_threat', emailEvent()], ['vuln_finding', vulnFinding()]]) {
      const first = soc.recordSignal({ kind, record: rec, db }, noDeps);
      // vuln_finding shares client:c1 with endpoint_alert, so it legitimately
      // ATTACHES to that incident rather than opening its own — assert the
      // re-record adds nothing, not that the incident has exactly one ref.
      const before = db.getIncidentById(first.incidentId).signalRefs.length;
      expect(soc.recordSignal({ kind, record: rec, db }, noDeps)).toBeNull();
      expect(db.getIncidentById(first.incidentId).signalRefs).toHaveLength(before);
    }
  });
});
