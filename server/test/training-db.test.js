import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-trdb-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

const MODS = [{ slug: 'phishing-recognition', title: 'Recognising phishing', summary: 'S', sections: [{ heading: 'H', body: 'B' }] }];
const SNAP = { periodDays: 90, generatedAt: 1, emailThreats: { total: 3, delivered: 1, blocked: 2, quarantined: 0, byType: { phishing: 3 } }, vulnFindings: { open: 2, bySeverity: { CRITICAL: 1, WARNING: 1, INFO: 0 }, scannedAt: 1 }, edrAlerts: { total: 0, active: 0, bySeverity: {} }, incidents: { opened: 1, critical: 1 } };

describe('trainingPacks', () => {
  it('creates a pack with snapshots and an empty narrative; module edits never reach it', () => {
    const liveModule = db.getTrainingModuleBySlug('phishing-recognition');
    const p = db.createTrainingPack({ companyId: 'co-A', createdBy: 'op@x', modules: [liveModule], signalSnapshot: SNAP });
    expect(p.narrative).toEqual({ draft: null, approved: null, approvedBy: null, approvedAt: null, model: null });
    db.updateTrainingModule(liveModule.id, { title: 'CHANGED' });
    expect(db.getTrainingPackById(p.id).modules[0].title).toBe('Recognising phishing'); // copy-on-create against a LIVE store row
  });
  it('company-scopes pack listing', () => {
    db.createTrainingPack({ companyId: 'co-A', createdBy: 'a', modules: MODS, signalSnapshot: SNAP });
    db.createTrainingPack({ companyId: 'co-B', createdBy: 'b', modules: MODS, signalSnapshot: SNAP });
    expect(db.listTrainingPacks('co-A')).toHaveLength(1);
    expect(db.listTrainingPacks('co-B')).toHaveLength(1);
  });
  it('narrative lifecycle: draft then approve (approvedAt stamped)', () => {
    const p = db.createTrainingPack({ companyId: 'co-A', createdBy: 'a', modules: MODS, signalSnapshot: SNAP });
    db.updateTrainingPackNarrative(p.id, { draft: { overview: 'D', moduleIntros: {} }, model: 'test-model' });
    let row = db.getTrainingPackById(p.id);
    expect(row.narrative.draft.overview).toBe('D');
    expect(row.narrative.approved).toBeNull();
    db.updateTrainingPackNarrative(p.id, { approved: { overview: 'A', moduleIntros: { 'phishing-recognition': 'Intro' } }, approvedBy: 'op@x' });
    row = db.getTrainingPackById(p.id);
    expect(row.narrative.approved.overview).toBe('A');
    expect(row.narrative.approvedBy).toBe('op@x');
    expect(row.narrative.approvedAt).toBeGreaterThan(0);
    expect(db.updateTrainingPackNarrative('nope', { draft: null })).toBeNull();
  });
  it('_trainingPackToApi strips companyId and model', () => {
    const p = db.createTrainingPack({ companyId: 'co-A', createdBy: 'a', modules: MODS, signalSnapshot: SNAP });
    db.updateTrainingPackNarrative(p.id, { draft: { overview: 'D', moduleIntros: {} }, model: 'secret-model' });
    const api = db._trainingPackToApi(db.getTrainingPackById(p.id));
    expect(api.companyId).toBeUndefined();
    expect(JSON.stringify(api)).not.toContain('secret-model');
    expect(api.narrative.draft.overview).toBe('D');
  });
});

describe('trainingSessions', () => {
  it('records, lists (newest deliveredAt first), and finds the latest per company', () => {
    db.createTrainingSession({ companyId: 'co-A', packId: null, deliveredAt: 1000, topics: ['phishing'], audienceCount: 5, deliveredBy: 'op@x', notes: '' });
    db.createTrainingSession({ companyId: 'co-A', packId: null, deliveredAt: 3000, topics: ['mfa'], audienceCount: 8, deliveredBy: 'op@x', notes: 'n' });
    db.createTrainingSession({ companyId: 'co-B', packId: null, deliveredAt: 9000, topics: ['x'], audienceCount: 1, deliveredBy: 'b', notes: '' });
    const a = db.listTrainingSessions('co-A');
    expect(a.map((s) => s.deliveredAt)).toEqual([3000, 1000]);
    expect(db.getLatestTrainingSession('co-A').deliveredAt).toBe(3000);
    expect(db.getLatestTrainingSession('co-none')).toBeNull();
  });
  it('deletes a session; _trainingSessionToApi strips companyId', () => {
    const s = db.createTrainingSession({ companyId: 'co-A', packId: null, deliveredAt: 1, topics: [], audienceCount: 0, deliveredBy: 'x', notes: '' });
    expect(db._trainingSessionToApi(s).companyId).toBeUndefined();
    expect(db.deleteTrainingSession(s.id).id).toBe(s.id);
    expect(db.deleteTrainingSession(s.id)).toBeNull();
    expect(db.listTrainingSessions('co-A')).toHaveLength(0);
  });
});
