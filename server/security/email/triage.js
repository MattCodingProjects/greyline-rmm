const { callLlm, extractJsonObject, clampConfidence } = require('../llm.js');
const { sanitizeUntrusted } = require('../promptSafety.js');

const VALID = ['routine', 'notable', 'escalate'];
const defaultEmailTriageDeps = { llm: callLlm, model: process.env.LLM_MODEL || 'unknown' };

const SYSTEM = `You are a tier-1 email-security analyst for Greyline, an AI-optimised MSP.
Classify a single email-threat event into exactly one class:
- "routine": handled automatically, no attention needed (e.g. blocked spam).
- "notable": worth logging for the client digest, low urgency.
- "escalate": a targeted/impersonation attack, a threat that was DELIVERED, or anything a technician should review now.
Write in plain business English. Do not use em-dashes; use commas, colons, or separate sentences.
Reply with ONLY a JSON object: {"class":"routine|notable|escalate","reason":"<one sentence, plain language for a business owner>","confidence":<integer 0-100>}.
Default to "escalate" when a threat reached a user's inbox or impersonates a person.`;

function buildMessages(event) {
  // POPIA note (L5): sender/recipient/subject are personal information and are
  // sent to the external LLM sub-processor (llm.js -> LLM_BASE_URL) for triage.
  // For regulated tenants, point LLM_BASE_URL at an EU/self-hosted endpoint. The
  // fields are bounded and fence-sanitized here (subject/sender are
  // attacker-authored on a phishing event) to blunt prompt injection.
  const user = [
    `Type: ${event.type}`,
    `Severity: ${event.severity}`,
    `Action taken: ${event.action}`,
    `From: ${sanitizeUntrusted(event.sender, 200)}`,
    `To: ${sanitizeUntrusted(event.recipient, 200)}`,
    `Subject: ${sanitizeUntrusted(event.subject, 300)}`,
  ].join('\n');
  return [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }];
}

function fallback(model) {
  return { class: 'notable', reason: 'Triage unavailable: flagged for human review.', confidence: 0, model };
}

async function triageEmailEvent(event, deps = defaultEmailTriageDeps) {
  let text;
  try { text = await deps.llm(buildMessages(event)); }
  catch { return fallback(deps.model); }
  const parsed = extractJsonObject(text);
  if (!parsed || !parsed.class || !VALID.includes(parsed.class)) return fallback(deps.model);
  return { class: parsed.class, reason: String(parsed.reason ?? '').slice(0, 500), confidence: clampConfidence(parsed.confidence), model: deps.model };
}

module.exports = { triageEmailEvent, defaultEmailTriageDeps };
