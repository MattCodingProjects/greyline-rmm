class TrainingSchemaError extends Error {
  constructor(message) { super(message); this.name = 'TrainingSchemaError'; }
}
class TrainingConflictError extends Error {
  constructor(message) { super(message); this.name = 'TrainingConflictError'; }
}

const SLUG_RE = /^[a-z0-9-]{1,60}$/;
const MAX_SECTIONS = 10, MAX_TITLE = 120, MAX_SUMMARY = 500, MAX_BODY = 4000;
const MAX_OVERVIEW = 4000, MAX_INTRO = 2000;
const MAX_TOPICS = 20, MAX_TOPIC = 120, MAX_NOTES = 2000, MAX_AUDIENCE = 100000;

function _str(v, label, max, { required = true } = {}) {
  if (typeof v !== 'string') throw new TrainingSchemaError(`${label} must be a string`);
  const s = v.trim();
  if (required && !s) throw new TrainingSchemaError(`${label} is required`);
  if (s.length > max) throw new TrainingSchemaError(`${label} exceeds ${max} chars`);
  return s;
}

function parseModulePayload(raw) {
  if (!raw || typeof raw !== 'object') throw new TrainingSchemaError('payload must be an object');
  const slug = _str(raw.slug, 'slug', 60);
  if (!SLUG_RE.test(slug)) throw new TrainingSchemaError('slug must be lowercase letters, digits, and hyphens');
  const title = _str(raw.title, 'title', MAX_TITLE);
  const summary = _str(raw.summary ?? '', 'summary', MAX_SUMMARY, { required: false });
  if (!Array.isArray(raw.sections)) throw new TrainingSchemaError('sections must be an array');
  if (raw.sections.length > MAX_SECTIONS) throw new TrainingSchemaError(`too many sections (max ${MAX_SECTIONS})`);
  const sections = raw.sections.map((s, i) => ({
    heading: _str(s?.heading, `section ${i} heading`, MAX_TITLE),
    body: _str(s?.body, `section ${i} body`, MAX_BODY),
  }));
  return { slug, title, summary, sections };
}

function parsePackCreatePayload(raw) {
  if (!raw || typeof raw !== 'object') throw new TrainingSchemaError('payload must be an object');
  const companyId = _str(raw.companyId, 'companyId', 200);
  if (!Array.isArray(raw.moduleIds) || raw.moduleIds.length === 0) throw new TrainingSchemaError('moduleIds must be a non-empty array');
  const moduleIds = raw.moduleIds.map((id, i) => _str(id, `moduleIds[${i}]`, 200));
  return { companyId, moduleIds };
}

// Approving empty or operator-written text is valid — an empty part is simply
// omitted from the printed pack. Clip (not reject) oversized text: the operator
// may be accepting a long LLM draft verbatim.
function parseNarrativePayload(raw) {
  if (!raw || typeof raw !== 'object') throw new TrainingSchemaError('payload must be an object');
  const overview = _str(raw.overview ?? '', 'overview', Infinity, { required: false }).slice(0, MAX_OVERVIEW);
  const moduleIntros = {};
  if (raw.moduleIntros !== undefined) {
    if (!raw.moduleIntros || typeof raw.moduleIntros !== 'object' || Array.isArray(raw.moduleIntros)) {
      throw new TrainingSchemaError('moduleIntros must be an object of strings');
    }
    for (const [slug, text] of Object.entries(raw.moduleIntros)) {
      if (typeof text !== 'string') throw new TrainingSchemaError(`moduleIntros.${slug} must be a string`);
      const t = text.trim().slice(0, MAX_INTRO);
      if (t) moduleIntros[slug] = t;
    }
  }
  return { overview, moduleIntros };
}

function parseSessionPayload(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') throw new TrainingSchemaError('payload must be an object');
  const companyId = _str(raw.companyId, 'companyId', 200);
  const packId = raw.packId === undefined || raw.packId === null ? null : _str(raw.packId, 'packId', 200);
  if (!Number.isInteger(raw.deliveredAt) || raw.deliveredAt <= 0) throw new TrainingSchemaError('deliveredAt must be an epoch-ms integer');
  // Evidence honesty: a delivery record cannot predate its own delivery.
  if (raw.deliveredAt > now) throw new TrainingSchemaError('deliveredAt may not be in the future');
  if (!Array.isArray(raw.topics)) throw new TrainingSchemaError('topics must be an array');
  if (raw.topics.length > MAX_TOPICS) throw new TrainingSchemaError(`too many topics (max ${MAX_TOPICS})`);
  const topics = raw.topics.map((t, i) => _str(t, `topics[${i}]`, MAX_TOPIC));
  if (!Number.isInteger(raw.audienceCount) || raw.audienceCount < 0 || raw.audienceCount > MAX_AUDIENCE) {
    throw new TrainingSchemaError(`audienceCount must be an integer 0-${MAX_AUDIENCE}`);
  }
  const notes = _str(raw.notes ?? '', 'notes', MAX_NOTES, { required: false });
  return { companyId, packId, deliveredAt: raw.deliveredAt, topics, audienceCount: raw.audienceCount, notes };
}

module.exports = {
  parseModulePayload, parsePackCreatePayload, parseNarrativePayload, parseSessionPayload,
  TrainingSchemaError, TrainingConflictError,
};
