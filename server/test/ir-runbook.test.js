import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { snapshotTemplate, applyStepUpdate, canComplete } = require('../security/ir/runbook.js');
const { IrSchemaError } = require('../security/ir/schema.js');

const template = () => ({
  id: 't1', name: 'G', phases: [
    { title: 'Detection', targetOffsetMinutes: 0, steps: [{ title: 'a', description: '' }, { title: 'b', description: '' }] },
    { title: 'Containment', targetOffsetMinutes: 15, steps: [{ title: 'c', description: '' }] },
  ],
});
const fresh = () => ({ phases: snapshotTemplate(template()) });

describe('snapshotTemplate', () => {
  it('deep-copies phases and initialises step state', () => {
    const t = template();
    const snap = snapshotTemplate(t);
    expect(snap[0].steps[0]).toEqual({ title: 'a', description: '', status: 'pending', actor: null, at: null, note: null });
    expect(snap[0].completedAt).toBeNull();
    snap[0].steps[0].title = 'mutated';
    expect(t.phases[0].steps[0].title).toBe('a'); // no shared references
  });
});

describe('applyStepUpdate', () => {
  it('marks done with actor/timestamp; auto-stamps the phase when its last step closes', () => {
    const rb = fresh();
    applyStepUpdate(rb, 0, 0, { status: 'done', actor: 'op', now: 1000 });
    expect(rb.phases[0].steps[0]).toMatchObject({ status: 'done', actor: 'op', at: 1000 });
    expect(rb.phases[0].completedAt).toBeNull(); // step b still pending
    applyStepUpdate(rb, 0, 1, { status: 'skipped', note: 'n/a here', actor: 'op', now: 2000 });
    expect(rb.phases[0].completedAt).toBe(2000);
  });
  it('preserves step.at on a note-only re-edit (same status), only restamping on a transition (L11)', () => {
    const rb = fresh();
    applyStepUpdate(rb, 0, 0, { status: 'done', actor: 'op', now: 1000 });
    expect(rb.phases[0].steps[0].at).toBe(1000);
    // Same status, just editing the note later — the recorded action time must not move.
    applyStepUpdate(rb, 0, 0, { status: 'done', note: 'added detail', actor: 'op2', now: 5000 });
    expect(rb.phases[0].steps[0].at).toBe(1000);
    expect(rb.phases[0].steps[0].note).toBe('added detail');
    // An actual transition DOES restamp.
    applyStepUpdate(rb, 0, 0, { status: 'skipped', note: 'reclassified', actor: 'op', now: 7000 });
    expect(rb.phases[0].steps[0].at).toBe(7000);
  });
  it('skip requires a non-empty note', () => {
    const rb = fresh();
    expect(() => applyStepUpdate(rb, 0, 0, { status: 'skipped', actor: 'op', now: 1 })).toThrow(IrSchemaError);
    expect(() => applyStepUpdate(rb, 0, 0, { status: 'skipped', note: '  ', actor: 'op', now: 1 })).toThrow(IrSchemaError);
  });
  it('reverting to pending clears actor/at/note and the phase timestamp', () => {
    const rb = fresh();
    applyStepUpdate(rb, 1, 0, { status: 'done', actor: 'op', now: 1000 });
    expect(rb.phases[1].completedAt).toBe(1000);
    applyStepUpdate(rb, 1, 0, { status: 'pending', actor: 'op', now: 2000 });
    expect(rb.phases[1].steps[0]).toMatchObject({ status: 'pending', actor: null, at: null, note: null });
    expect(rb.phases[1].completedAt).toBeNull();
  });
  it('rejects bad indices and bad status', () => {
    const rb = fresh();
    expect(() => applyStepUpdate(rb, 9, 0, { status: 'done', actor: 'op', now: 1 })).toThrow(IrSchemaError);
    expect(() => applyStepUpdate(rb, 0, 9, { status: 'done', actor: 'op', now: 1 })).toThrow(IrSchemaError);
    expect(() => applyStepUpdate(rb, 0, 0, { status: 'finished', actor: 'op', now: 1 })).toThrow(IrSchemaError);
  });
  it('editing a step of an already-closed phase preserves the original completedAt', () => {
    const rb = fresh();
    applyStepUpdate(rb, 1, 0, { status: 'done', actor: 'op', now: 1000 });
    expect(rb.phases[1].completedAt).toBe(1000);
    applyStepUpdate(rb, 1, 0, { status: 'skipped', note: 'correcting the record', actor: 'op', now: 9999 });
    expect(rb.phases[1].completedAt).toBe(1000); // NOT rewritten to 9999
  });
});

describe('canComplete', () => {
  it('is true only when every step is done or skipped', () => {
    const rb = fresh();
    expect(canComplete(rb)).toBe(false);
    applyStepUpdate(rb, 0, 0, { status: 'done', actor: 'op', now: 1 });
    applyStepUpdate(rb, 0, 1, { status: 'skipped', note: 'covered by a', actor: 'op', now: 2 });
    expect(canComplete(rb)).toBe(false);
    applyStepUpdate(rb, 1, 0, { status: 'done', actor: 'op', now: 3 });
    expect(canComplete(rb)).toBe(true);
  });
});
