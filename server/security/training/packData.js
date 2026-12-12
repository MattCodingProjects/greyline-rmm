const { TrainingConflictError } = require('./schema.js');
const { stripEmDashes } = require('../reportText.js');

function buildTrainingPackDoc(packId, db) {
  const pack = db.getTrainingPackById(packId);
  if (!pack) return null;
  // A pack rendered before approval would show LLM output no operator has read.
  if (!pack.narrative.approved) throw new TrainingConflictError('pack document is available only once the narrative is approved');
  const company = db.getCompany(pack.companyId);
  const approved = pack.narrative.approved;
  return {
    company: company?.name ?? pack.companyId,
    createdAt: pack.createdAt,
    approvedAt: pack.narrative.approvedAt,
    snapshot: pack.signalSnapshot,
    overview: (approved.overview || '').trim() ? stripEmDashes(approved.overview) : null,
    modules: pack.modules.map((m) => ({
      slug: m.slug, title: m.title, summary: m.summary, sections: m.sections,
      intro: stripEmDashes(approved.moduleIntros?.[m.slug] ?? null),
    })),
    // Company-wide by design: the pack's delivery table is the organisation's
    // training-evidence trail (sessions often have no packId), not a per-pack log.
    sessions: db.listTrainingSessions(pack.companyId).map((s) => ({
      deliveredAt: s.deliveredAt, topics: s.topics, audienceCount: s.audienceCount, deliveredBy: s.deliveredBy,
    })),
    generatedAt: Date.now(),
  };
}

module.exports = { buildTrainingPackDoc };
