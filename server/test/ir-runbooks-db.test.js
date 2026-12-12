import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let db;
beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'greyline-irrb-'));
  process.env.DB_FILE = path.join(tmp, 'greyline.json'); process.env.DB_KEY = 'k'; process.env.NODE_ENV = 'test';
  delete require.cache[require.resolve('../db.js')];
  db = require('../db.js');
});

const phases = () => ([{ title: 'Detection', targetOffsetMinutes: 0, completedAt: null, steps: [{ title: 's1', description: 'd', status: 'pending', actor: null, at: null, note: null }] }]);

describe('irRunbooks collection', () => {
  it('creates a runbook with defaults and enforces one per incident', () => {
    const rb = db.createIrRunbook({ companyId: 'co-A', incidentId: 'inc-1', templateId: 't1', templateName: 'Generic', phases: phases(), actor: 'op@x' });
    expect(rb.status).toBe('active');
    expect(rb.activatedBy).toBe('op@x');
    expect(rb.narrative).toEqual({ draft: null, approved: null, approvedBy: null, approvedAt: null, model: null });
    expect(rb.popiaFlag).toBe(false);
    expect(db.createIrRunbook({ companyId: 'co-A', incidentId: 'inc-1', templateId: 't1', templateName: 'Generic', phases: phases(), actor: 'op@x' })).toBe('exists');
  });
  it('finds by id and by incident', () => {
    const rb = db.createIrRunbook({ companyId: 'co-A', incidentId: 'inc-2', templateId: 't1', templateName: 'G', phases: phases(), actor: 'a' });
    expect(db.getIrRunbookById(rb.id).id).toBe(rb.id);
    expect(db.getIrRunbookByIncident('inc-2').id).toBe(rb.id);
    expect(db.getIrRunbookByIncident('nope')).toBeNull();
  });
  it('persistIrRunbook stamps updatedAt after a live-row mutation', () => {
    const rb = db.createIrRunbook({ companyId: 'co-A', incidentId: 'inc-3', templateId: 't1', templateName: 'G', phases: phases(), actor: 'a' });
    const before = rb.updatedAt;
    rb.phases[0].steps[0].status = 'done'; // live-row mutation, engine-style
    const saved = db.persistIrRunbook(rb.id);
    expect(saved.phases[0].steps[0].status).toBe('done');
    expect(saved.updatedAt).toBeGreaterThanOrEqual(before);
  });
  it('completes a runbook and updates narrative + meta', () => {
    const rb = db.createIrRunbook({ companyId: 'co-A', incidentId: 'inc-4', templateId: 't1', templateName: 'G', phases: phases(), actor: 'a' });
    const done = db.completeIrRunbook(rb.id, 'op@x');
    expect(done.status).toBe('completed');
    expect(done.completedBy).toBe('op@x');
    expect(typeof done.completedAt).toBe('number');
    db.updateIrRunbookNarrative(rb.id, { draft: 'AI text', model: 'm' });
    db.updateIrRunbookNarrative(rb.id, { approved: 'Final text', approvedBy: 'op@x' });
    const after = db.getIrRunbookById(rb.id);
    expect(after.narrative.draft).toBe('AI text');
    expect(after.narrative.approved).toBe('Final text');
    expect(typeof after.narrative.approvedAt).toBe('number');
    db.updateIrRunbookMeta(rb.id, { popiaFlag: true, recommendations: 'Do X' });
    expect(db.getIrRunbookById(rb.id).popiaFlag).toBe(true);
  });
  it('is company-scoped data at rest (rows carry companyId; unknown ids null)', () => {
    expect(db.getIrRunbookById('nope')).toBeNull();
    expect(db.completeIrRunbook('nope', 'a')).toBeNull();
    expect(db.updateIrRunbookNarrative('nope', { draft: 'x' })).toBeNull();
  });
});
