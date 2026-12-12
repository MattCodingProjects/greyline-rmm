const { callLlm, extractJsonObject, clampConfidence } = require('./llm.js');
const { buildTriageMessages } = require('./triagePrompt.js');

const VALID = ['ignore', 'auto_fix', 'escalate'];

const defaultTriageDeps = { llm: callLlm, model: process.env.LLM_MODEL || 'unknown' };

function humanReviewFallback(model) {
  return { action: 'escalate', reason: 'Triage unavailable — routed to human review.', confidence: 0, model };
}

async function triageFinding(finding, deps = defaultTriageDeps) {
  let text;
  try {
    text = await deps.llm(buildTriageMessages(finding));
  } catch {
    return humanReviewFallback(deps.model);
  }
  const parsed = extractJsonObject(text);
  if (!parsed || !parsed.action || !VALID.includes(parsed.action)) return humanReviewFallback(deps.model);
  return { action: parsed.action, reason: String(parsed.reason ?? '').slice(0, 500), confidence: clampConfidence(parsed.confidence), model: deps.model };
}

module.exports = { triageFinding, defaultTriageDeps };
