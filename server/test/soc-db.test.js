// server/test/soc-db.test.js
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-socdb-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

const ref = (kind, refId) => ({ kind, refId });

describe('incident db helpers', () => {
  it('creates an incident with the full shape', () => {
    const row = db.createIncident({
      companyId: 'co-A', severity: 'CRITICAL', title: 'Ransomware canary tripped — LAPTOP-1',
      signalRef: ref('endpoint_alert', 7), correlationKeys: ['client:c1'], signalAt: 1000,
    });
    expect(row.id).toBeTruthy();
    expect(row.status).toBe('open');
    expect(row.severity).toBe('CRITICAL');
    expect(row.signalRefs).toHaveLength(1);
    expect(row.signalRefs[0]).toMatchObject({ kind: 'endpoint_alert', refId: 7 });
    expect(row.firstSignalAt).toBe(1000);
    expect(row.lastSignalAt).toBe(1000);
    expect(row.assessmentState).toBe('pending');
    expect(row.assessment).toBeNull();
    expect(row.relatedIncidentId).toBeNull();
  });

  it('findIncidentBySignalRef finds across all incidents', () => {
    db.createIncident({ companyId: 'co-A', severity: 'WARNING', title: 't', signalRef: ref('email_threat', 'e1'), correlationKeys: ['user:a@b'], signalAt: 1 });
    expect(db.findIncidentBySignalRef('email_threat', 'e1')).toBeTruthy();
    expect(db.findIncidentBySignalRef('email_threat', 'e2')).toBeNull();
    expect(db.findIncidentBySignalRef('vuln_finding', 'e1')).toBeNull(); // kind matters
  });

  it('findActiveIncidentByKeys: company-scoped, window-bounded, most recent wins, resolved excluded', () => {
    const a = db.createIncident({ companyId: 'co-A', severity: 'WARNING', title: 'a', signalRef: ref('endpoint_alert', 1), correlationKeys: ['client:c1'], signalAt: 1000 });
    const b = db.createIncident({ companyId: 'co-A', severity: 'WARNING', title: 'b', signalRef: ref('endpoint_alert', 2), correlationKeys: ['client:c1', 'ip:10.0.0.5'], signalAt: 2000 });
    // same keys, DIFFERENT company — must never match (cross-tenant isolation)
    db.createIncident({ companyId: 'co-B', severity: 'CRITICAL', title: 'x', signalRef: ref('endpoint_alert', 3), correlationKeys: ['client:c1'], signalAt: 3000 });
    const hit = db.findActiveIncidentByKeys('co-A', ['client:c1'], 0);
    expect(hit.id).toBe(b.id); // most recent lastSignalAt
    expect(db.findActiveIncidentByKeys('co-A', ['client:c1'], 1500).id).toBe(b.id); // a is outside window
    expect(db.findActiveIncidentByKeys('co-A', ['client:c1'], 2500)).toBeNull();
    expect(db.findActiveIncidentByKeys('co-A', ['user:none@x'], 0)).toBeNull();
    db.updateIncidentStatus(b.id, 'resolved', 'op', '');
    expect(db.findActiveIncidentByKeys('co-A', ['ip:10.0.0.5'], 0)).toBeNull(); // resolved excluded
    expect(db.findActiveIncidentByKeys('co-A', ['client:c1'], 0).id).toBe(a.id); // falls back to a
  });

  it('attachSignalToIncident appends ref, unions keys, raises severity, reports escalation', () => {
    const row = db.createIncident({ companyId: 'co-A', severity: 'WARNING', title: 't', signalRef: ref('endpoint_alert', 1), correlationKeys: ['client:c1'], signalAt: 1000 });
    const r1 = db.attachSignalToIncident(row.id, { signalRef: ref('email_threat', 'e1'), severity: 'INFO', keys: ['user:a@b'], signalAt: 2000 });
    expect(r1.escalatedToCritical).toBe(false);
    expect(r1.incident.severity).toBe('WARNING'); // INFO can't lower it
    expect(r1.incident.correlationKeys).toEqual(expect.arrayContaining(['client:c1', 'user:a@b']));
    expect(r1.incident.lastSignalAt).toBe(2000);
    const r2 = db.attachSignalToIncident(row.id, { signalRef: ref('vuln_finding', 'f1'), severity: 'CRITICAL', keys: ['client:c1'], signalAt: 3000 });
    expect(r2.escalatedToCritical).toBe(true);
    expect(r2.incident.severity).toBe('CRITICAL');
    expect(r2.incident.signalRefs).toHaveLength(3);
    expect(db.attachSignalToIncident('nope', { signalRef: ref('email_threat', 'x'), severity: 'INFO', keys: [], signalAt: 1 })).toBeNull();
  });

  it('listIncidents sorts severity-first then recency, filters by company set and status, caps by limit', () => {
    db.createIncident({ companyId: 'co-A', severity: 'WARNING', title: 'w-old', signalRef: ref('endpoint_alert', 1), correlationKeys: ['k1'], signalAt: 1000 });
    db.createIncident({ companyId: 'co-A', severity: 'CRITICAL', title: 'c', signalRef: ref('endpoint_alert', 2), correlationKeys: ['k2'], signalAt: 500 });
    db.createIncident({ companyId: 'co-B', severity: 'WARNING', title: 'w-new', signalRef: ref('endpoint_alert', 3), correlationKeys: ['k3'], signalAt: 2000 });
    const all = db.listIncidents({});
    expect(all.map((i) => i.title)).toEqual(['c', 'w-new', 'w-old']);
    expect(all[0].signalCounts).toEqual({ endpoint_alert: 1, email_threat: 0, vuln_finding: 0, edr_alert: 0 });
    expect(db.listIncidents({ companyIds: ['co-B'] })).toHaveLength(1);
    expect(db.listIncidents({ limit: 2 })).toHaveLength(2);
    const c = db.listIncidents({})[0];
    db.updateIncidentStatus(c.id, 'resolved', 'op', 'done');
    expect(db.listIncidents({}).map((i) => i.title)).toEqual(['w-new', 'w-old']); // default statuses exclude resolved
    expect(db.listIncidents({ statuses: ['resolved'] })).toHaveLength(1);
  });

  it('updateIncidentStatus enforces transitions and stamps actor', () => {
    const row = db.createIncident({ companyId: 'co-A', severity: 'INFO', title: 't', signalRef: ref('endpoint_alert', 1), correlationKeys: ['k'], signalAt: 1 });
    expect(db.updateIncidentStatus(row.id, 'resolved', 'op@x.com', 'note')).toMatchObject({ status: 'resolved', resolvedBy: 'op@x.com', resolutionNote: 'note' });
    expect(db.updateIncidentStatus(row.id, 'acknowledged', 'op@x.com', '')).toBe('invalid_transition'); // resolved is terminal
    const row2 = db.createIncident({ companyId: 'co-A', severity: 'INFO', title: 't2', signalRef: ref('endpoint_alert', 2), correlationKeys: ['k'], signalAt: 1 });
    expect(db.updateIncidentStatus(row2.id, 'acknowledged', 'a@x.com', '')).toMatchObject({ status: 'acknowledged', acknowledgedBy: 'a@x.com' });
    expect(db.updateIncidentStatus('nope', 'resolved', 'x', '')).toBeNull();
  });

  it('updateIncidentAssessment writes narrative fields only; markIncidentNotified stamps', () => {
    const row = db.createIncident({ companyId: 'co-A', severity: 'CRITICAL', title: 'orig', signalRef: ref('endpoint_alert', 1), correlationKeys: ['k'], signalAt: 1 });
    const ok = db.updateIncidentAssessment(row.id, { state: 'done', assessment: { summary: 's', recommendedAction: 'r', confidence: 80, model: 'm', assessedAt: 5 }, title: 'better title' });
    expect(ok.assessmentState).toBe('done');
    expect(ok.title).toBe('better title');
    expect(ok.severity).toBe('CRITICAL'); // untouched
    const failed = db.updateIncidentAssessment(row.id, { state: 'failed' });
    expect(failed.assessmentState).toBe('failed');
    expect(db.markIncidentNotified(row.id, 'notifiedAt').notifiedAt).toBeTypeOf('number');
    expect(db.markIncidentNotified(row.id, 'escalationNotifiedAt').escalationNotifiedAt).toBeTypeOf('number');
  });

  it('caps the collection and survives reset()', { timeout: 30000 }, () => {
    for (let i = 0; i < 2005; i++) db.createIncident({ companyId: 'co-A', severity: 'INFO', title: 't' + i, signalRef: ref('endpoint_alert', i), correlationKeys: ['k' + i], signalAt: i });
    expect(db.listIncidents({ statuses: ['open'], limit: 5000 }).length).toBeLessThanOrEqual(2000);
    db._resetForTests();
    expect(db.listIncidents({ statuses: ['open'] })).toHaveLength(0);
  });

  it('createEmailEvents returns the created rows', () => {
    const r = db.createEmailEvents({ companyId: 'co-A', events: [{ externalId: '1', type: 'phishing', severity: 'WARNING', sender: 'a@b', recipient: 'c@d', subject: 's', action: 'delivered', detectedAt: 1, provider: 'm365', triage: null }] });
    expect(r.count).toBe(1);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].id).toBeTruthy();
    expect(r.rows[0].companyId).toBe('co-A');
  });

  it('raises an incident severity only when the new rank is higher', () => {
    const inc = db.createIncident({
      companyId: 'co-A', severity: 'WARNING', title: 'Suspicious login',
      signalRef: ref('edr_alert', 'a1'), correlationKeys: ['user:jane@co.za'], signalAt: 1000,
    });
    const raised = db.raiseIncidentSeverity(inc.id, 'CRITICAL');
    expect(raised.incident.severity).toBe('CRITICAL');
    expect(raised.escalatedToCritical).toBe(true);
    // Monotonic: a vendor downgrade never lowers the incident.
    expect(db.raiseIncidentSeverity(inc.id, 'WARNING')).toBeNull();
    expect(db.getIncidentById(inc.id).severity).toBe('CRITICAL');
    // Equal rank is not a raise.
    expect(db.raiseIncidentSeverity(inc.id, 'CRITICAL')).toBeNull();
  });
  it('reports escalatedToCritical false when the incident was already CRITICAL', () => {
    const inc = db.createIncident({
      companyId: 'co-A', severity: 'INFO', title: 'Printer HTTP',
      signalRef: ref('edr_alert', 'a2'), correlationKeys: [], signalAt: 1000,
    });
    expect(db.raiseIncidentSeverity(inc.id, 'WARNING').escalatedToCritical).toBe(false);
  });
  it('never re-ranks a resolved incident, and returns null for a missing one', () => {
    const inc = db.createIncident({
      companyId: 'co-A', severity: 'WARNING', title: 'Suspicious login',
      signalRef: ref('edr_alert', 'a3'), correlationKeys: [], signalAt: 1000,
    });
    db.updateIncidentStatus(inc.id, 'resolved', 'operator@greyline', 'handled');
    expect(db.raiseIncidentSeverity(inc.id, 'CRITICAL')).toBeNull();
    expect(db.getIncidentById(inc.id).severity).toBe('WARNING');
    expect(db.raiseIncidentSeverity('no-such-id', 'CRITICAL')).toBeNull();
  });
});

describe('EDR re-sync db helpers', () => {
  const alert = (over = {}) => ({ externalId: 'da-1', title: 'Suspicious login', category: 'suspiciousActivity', severity: 'WARNING', vendorSeverity: 'medium', status: 'active', deviceName: 'ws-1', deviceIp: '10.0.0.9', user: 'jane@co.za', detectedAt: 1000, provider: 'defender', triage: null, ...over });

  it('reports the previous status and severity on a real change, and null on none', () => {
    db.createEdrAlerts({ companyId: 'co-A', alerts: [alert()] });
    const res = db.updateEdrAlertByExternalId({ companyId: 'co-A', externalId: 'da-1', status: 'resolved', severity: 'CRITICAL', category: 'suspiciousActivity', vendorSeverity: 'high' });
    expect(res.prevStatus).toBe('active');
    expect(res.prevSeverity).toBe('WARNING');
    expect(res.row.status).toBe('resolved');
    expect(res.row.severity).toBe('CRITICAL');
    // Re-applying the same values changes nothing.
    expect(db.updateEdrAlertByExternalId({ companyId: 'co-A', externalId: 'da-1', status: 'resolved', severity: 'CRITICAL', category: 'suspiciousActivity', vendorSeverity: 'high' })).toBeNull();
    expect(db.updateEdrAlertByExternalId({ companyId: 'co-A', externalId: 'nope', status: 'active' })).toBeNull();
  });
  it('writes triage fields onto an existing alert row', () => {
    const { rows } = db.createEdrAlerts({ companyId: 'co-A', alerts: [alert()] });
    const updated = db.setEdrAlertTriage(rows[0].id, { class: 'escalate', reason: 'active credential theft', confidence: 91, model: 'm' });
    expect(updated.triageClass).toBe('escalate');
    expect(updated.triageReason).toBe('active credential theft');
    expect(updated.triageConfidence).toBe(91);
    expect(updated.triageModel).toBe('m');
    expect(db.setEdrAlertTriage('no-such-id', { class: 'routine' })).toBeNull();
  });
});
