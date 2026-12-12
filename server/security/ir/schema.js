class IrSchemaError extends Error {
  constructor(message) { super(message); this.name = 'IrSchemaError'; }
}
class IrConflictError extends Error {
  constructor(message) { super(message); this.name = 'IrConflictError'; }
}

const KINDS = ['generic', 'ransomware', 'phishing'];
const MAX_PHASES = 10, MAX_STEPS = 15, MAX_TITLE = 120, MAX_DESC = 500, MAX_OFFSET = 100000;

function _str(v, label, max, { required = true } = {}) {
  if (typeof v !== 'string') throw new IrSchemaError(`${label} must be a string`);
  const s = v.trim();
  if (required && !s) throw new IrSchemaError(`${label} is required`);
  if (s.length > max) throw new IrSchemaError(`${label} exceeds ${max} chars`);
  return s;
}

function parseTemplatePayload(raw) {
  if (!raw || typeof raw !== 'object') throw new IrSchemaError('payload must be an object');
  const name = _str(raw.name, 'name', MAX_TITLE);
  if (!KINDS.includes(raw.incidentKindHint)) throw new IrSchemaError(`incidentKindHint must be one of ${KINDS.join('|')}`);
  if (!Array.isArray(raw.phases) || raw.phases.length === 0) throw new IrSchemaError('phases must be a non-empty array');
  if (raw.phases.length > MAX_PHASES) throw new IrSchemaError(`too many phases (max ${MAX_PHASES})`);
  const phases = raw.phases.map((p, i) => {
    if (!p || typeof p !== 'object') throw new IrSchemaError(`phase ${i} must be an object`);
    const title = _str(p.title, `phase ${i} title`, MAX_TITLE);
    const off = p.targetOffsetMinutes;
    if (!Number.isInteger(off) || off < 0 || off > MAX_OFFSET) throw new IrSchemaError(`phase ${i} targetOffsetMinutes must be an integer 0-${MAX_OFFSET}`);
    if (!Array.isArray(p.steps) || p.steps.length === 0) throw new IrSchemaError(`phase ${i} steps must be a non-empty array`);
    if (p.steps.length > MAX_STEPS) throw new IrSchemaError(`phase ${i} has too many steps (max ${MAX_STEPS})`);
    const steps = p.steps.map((s, j) => ({
      title: _str(s?.title, `phase ${i} step ${j} title`, MAX_TITLE),
      description: _str(s?.description ?? '', `phase ${i} step ${j} description`, MAX_DESC, { required: false }),
    }));
    return { title, targetOffsetMinutes: off, steps };
  });
  return { name, incidentKindHint: raw.incidentKindHint, phases };
}

module.exports = { parseTemplatePayload, IrSchemaError, IrConflictError };
