import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db, buildTrainingPackDoc, TrainingConflictError;

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-trdoc-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
  ({ buildTrainingPackDoc } = require('../security/training/packData.js'));
  ({ TrainingConflictError } = require('../security/training/schema.js'));
});

const MODS = [
  { slug: 'phishing-recognition', title: 'Recognising phishing', summary: 'S', sections: [{ heading: 'H', body: 'B' }] },
  { slug: 'passwords-mfa', title: 'Passwords & MFA', summary: 'S2', sections: [] },
];
const SNAP = { periodDays: 90, generatedAt: 1, emailThreats: { total: 0, delivered: 0, blocked: 0, quarantined: 0, byType: {} }, vulnFindings: { open: 0, bySeverity: { CRITICAL: 0, WARNING: 0, INFO: 0 }, scannedAt: null }, edrAlerts: { total: 0, active: 0, bySeverity: {} }, incidents: { opened: 0, critical: 0 } };
const EVIDENCE_MODS = [{
  slug: 'phishing-recognition',
  title: 'Recognising phishing — the basics',
  summary: 'Spot and report phishing — the most common way in.',
  sections: [{ heading: 'Why it works', body: 'Urgency plus trust — that is the whole trick.' }],
}];

describe('buildTrainingPackDoc', () => {
  it('returns null for an unknown pack; 409-throws before approval (the draft is never client-visible)', () => {
    expect(buildTrainingPackDoc('nope', db)).toBeNull();
    const co = db.createCompany({ name: 'Demo Co' });
    const p = db.createTrainingPack({ companyId: co.id, createdBy: 'op', modules: MODS, signalSnapshot: SNAP });
    expect(() => buildTrainingPackDoc(p.id, db)).toThrow(TrainingConflictError); // fresh pack, no narrative writes yet
    db.updateTrainingPackNarrative(p.id, { draft: { overview: 'SECRET DRAFT', moduleIntros: {} }, model: 'm' });
    expect(() => buildTrainingPackDoc(p.id, db)).toThrow(TrainingConflictError);
  });
  it('renders the approved narrative only, with per-module intros and delivery history', () => {
    const co = db.createCompany({ name: 'Demo Co' });
    const p = db.createTrainingPack({ companyId: co.id, createdBy: 'op', modules: MODS, signalSnapshot: SNAP });
    db.updateTrainingPackNarrative(p.id, { draft: { overview: 'SECRET DRAFT', moduleIntros: { 'passwords-mfa': 'SECRET INTRO' } }, model: 'm' });
    db.updateTrainingPackNarrative(p.id, { approved: { overview: 'Approved overview.', moduleIntros: { 'phishing-recognition': 'Approved intro.' } }, approvedBy: 'op@x' });
    db.createTrainingSession({ companyId: co.id, packId: p.id, deliveredAt: 5000, topics: ['phishing'], audienceCount: 9, deliveredBy: 'op@x', notes: '' });
    const doc = buildTrainingPackDoc(p.id, db);
    expect(doc.company).toBe('Demo Co');
    expect(doc.overview).toBe('Approved overview.');
    expect(JSON.stringify(doc)).not.toContain('SECRET'); // draft never leaks
    expect(doc.modules[0].intro).toBe('Approved intro.');
    expect(doc.modules[1].intro).toBeNull(); // approved has no intro for this slug
    expect(doc.sessions).toEqual([{ deliveredAt: 5000, topics: ['phishing'], audienceCount: 9, deliveredBy: 'op@x' }]);
    expect(doc.snapshot.emailThreats.total).toBe(0);
  });
  it('empty approved overview renders as null (omitted, not empty string)', () => {
    const co = db.createCompany({ name: 'Demo Co' });
    const p = db.createTrainingPack({ companyId: co.id, createdBy: 'op', modules: MODS, signalSnapshot: SNAP });
    db.updateTrainingPackNarrative(p.id, { approved: { overview: '', moduleIntros: {} }, approvedBy: 'op@x' });
    expect(buildTrainingPackDoc(p.id, db).overview).toBeNull();
    const p2 = db.createTrainingPack({ companyId: co.id, createdBy: 'op', modules: MODS, signalSnapshot: SNAP });
    db.updateTrainingPackNarrative(p2.id, { approved: { overview: '   ', moduleIntros: {} }, approvedBy: 'op@x' });
    expect(buildTrainingPackDoc(p2.id, db).overview).toBeNull();
  });
  it('strips em-dashes from the approved overview and module intros', () => {
    const co = db.createCompany({ name: 'Demo Co' });
    const p = db.createTrainingPack({ companyId: co.id, createdBy: 'op', modules: EVIDENCE_MODS, signalSnapshot: SNAP });
    db.updateTrainingPackNarrative(p.id, { approved: {
      overview: 'Your team saw real phishing — awareness is the control that closes it.',
      moduleIntros: { 'phishing-recognition': 'You had 12 attempts — here is what to look for.' },
    }, approvedBy: 'op@x' });
    const doc = buildTrainingPackDoc(p.id, db);
    expect(doc.overview).toBe('Your team saw real phishing, awareness is the control that closes it.');
    expect(doc.modules[0].intro).toBe('You had 12 attempts, here is what to look for.');
    // Module content is snapshotted Greyline-authored copy, not LLM narrative:
    // the seam must not rewrite it.
    expect(doc.modules[0].title).toBe('Recognising phishing — the basics');
    expect(doc.modules[0].summary).toBe('Spot and report phishing — the most common way in.');
    expect(doc.modules[0].sections[0].body).toBe('Urgency plus trust — that is the whole trick.');
  });
});
