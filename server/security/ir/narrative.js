const { callLlm } = require('../llm.js');

const defaultNarrativeDeps = { llm: callLlm, model: process.env.LLM_MODEL || 'unknown' };
const MAX_DRAFT = 4000;

const SYSTEM = `You are an incident-response scribe for Greyline, an AI-optimised MSP.
Write a plain-English post-incident narrative (2-4 short paragraphs) for a non-technical business owner:
what happened, how it was detected, what Greyline did, and the outcome. Use only the facts provided.
No headings, no bullet lists, no technical jargon without a one-clause explanation, no blame.
Write in plain business English. Do not use em-dashes; use commas, colons, or separate sentences.
This is a DRAFT for a human operator to edit — do not address the client directly with promises.`;

function _facts(incident, signals, runbook) {
  const sig = signals.filter((s) => !s.missing).map((s) => `- [${s.kind}] ${s.title} at ${new Date(s.occurredAt).toISOString()}`).join('\n');
  const steps = runbook.phases.map((p) =>
    `${p.title}${p.completedAt ? ` (closed ${new Date(p.completedAt).toISOString()})` : ''}:\n` +
    p.steps.map((s) => `  - ${s.title}: ${s.status}${s.note ? ` (${s.note})` : ''}`).join('\n')
  ).join('\n');
  return `Incident: ${incident.title} (severity ${incident.severity}, detected ${new Date(incident.createdAt).toISOString()})\nSignals:\n${sig || '- none recorded'}\nResponse steps executed:\n${steps}`;
}

// Never throws; a null draft simply means the operator writes from scratch.
async function draftNarrative(incident, signals, runbook, deps = defaultNarrativeDeps) {
  try {
    const text = await deps.llm([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: _facts(incident, signals, runbook) },
    ]);
    const draft = typeof text === 'string' ? text.trim().slice(0, MAX_DRAFT) : '';
    return { draft: draft || null, model: deps.model };
  } catch {
    return { draft: null, model: deps.model };
  }
}

module.exports = { draftNarrative, defaultNarrativeDeps };
