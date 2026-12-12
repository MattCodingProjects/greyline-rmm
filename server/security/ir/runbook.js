const { IrSchemaError } = require('./schema.js');

// Copy-on-activate: the runbook owns its phases outright — template edits
// after activation must never reach an executed record.
function snapshotTemplate(template) {
  return template.phases.map((p) => ({
    title: p.title, targetOffsetMinutes: p.targetOffsetMinutes, completedAt: null,
    steps: p.steps.map((s) => ({ title: s.title, description: s.description, status: 'pending', actor: null, at: null, note: null })),
  }));
}

const STATUSES = ['done', 'skipped', 'pending'];

// Mutates the LIVE runbook row (db.persistIrRunbook stamps + saves afterwards).
function applyStepUpdate(runbook, phaseIdx, stepIdx, { status, note, actor, now }) {
  const phase = runbook.phases?.[phaseIdx];
  if (!phase) throw new IrSchemaError('unknown phase');
  const step = phase.steps?.[stepIdx];
  if (!step) throw new IrSchemaError('unknown step');
  if (!STATUSES.includes(status)) throw new IrSchemaError(`status must be one of ${STATUSES.join('|')}`);
  if (status === 'skipped' && !(typeof note === 'string' && note.trim())) {
    // Evidence honesty: the report shows WHY a step was not done.
    throw new IrSchemaError('skipping a step requires a note');
  }
  if (status === 'pending') {
    step.status = 'pending'; step.actor = null; step.at = null; step.note = null;
    phase.completedAt = null; // the phase is no longer closed
    return runbook;
  }
  // Edge-detect the open→closed transition to avoid rewriting completedAt on re-edits.
  const wasOpen = phase.steps.some((s) => s.status === 'pending');
  // Preserve the recorded action time on a note-only re-edit (L11): only (re)stamp
  // step.at on an actual status transition, not when the status is unchanged.
  const isNoteOnlyReedit = step.status === status && step.at != null;
  step.status = status;
  step.actor = actor;
  if (!isNoteOnlyReedit) step.at = now;
  step.note = status === 'skipped' ? note.trim().slice(0, 500) : (typeof note === 'string' && note.trim() ? note.trim().slice(0, 500) : null);
  if (wasOpen && phase.steps.every((s) => s.status !== 'pending')) phase.completedAt = now;
  return runbook;
}

function canComplete(runbook) {
  return runbook.phases.every((p) => p.steps.every((s) => s.status === 'done' || s.status === 'skipped'));
}

module.exports = { snapshotTemplate, applyStepUpdate, canComplete };
