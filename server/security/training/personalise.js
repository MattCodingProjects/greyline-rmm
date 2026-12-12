const { callLlm } = require('../llm.js');

const defaultPersonaliseDeps = { llm: callLlm, model: process.env.LLM_MODEL || 'unknown' };
const MAX_OVERVIEW = 4000, MAX_INTRO = 2000;

// callLlm caps completions at 600 tokens — the prompt asks for SHORT text so a
// full overview + intros always fits.
const SYSTEM = `You are a security-awareness writer for Greyline, an AI-optimised MSP.
Personalise training material for a client organisation using ONLY the deterministic counts provided —
never invent incidents, numbers, names, or examples. Plain English for non-technical staff; direct and
encouraging, no scare tactics. This is a DRAFT a human operator will edit before any client sees it.
Write in plain business English. Do not use em-dashes; use commas, colons, or separate sentences.
Respond with STRICT JSON only, no prose around it:
{"overview": "...", "moduleIntros": {"<module-slug>": "..."}}
"overview": 2-3 sentences on this organisation's recent threat picture and why awareness matters to them.
Each moduleIntros value: 1-2 sentences tying that module to the organisation's numbers (or to general
good practice when the relevant counts are zero). Keep the whole reply under 350 words.`;

// Counts and Greyline-authored module text only — no attacker-controlled
// strings (subjects, senders, usernames) reach the prompt.
function _facts(pack, companyName) {
  const s = pack.signalSnapshot;
  return [
    `Client organisation: ${companyName}`,
    `Period: last ${s.periodDays} days`,
    `Email threats: ${s.emailThreats.total} total; ${s.emailThreats.delivered} reached an inbox; counts by type: ${JSON.stringify(s.emailThreats.byType)}`,
    `Open vulnerability findings: ${s.vulnFindings.open}; by severity: ${JSON.stringify(s.vulnFindings.bySeverity)}`,
    `EDR alerts: ${s.edrAlerts.total} total, ${s.edrAlerts.active} active`,
    `Security incidents: ${s.incidents.opened} opened, ${s.incidents.critical} critical`,
    `Selected modules: ${pack.modules.map((m) => `${m.slug} ("${m.title}": ${m.summary})`).join('; ')}`,
  ].join('\n');
}

// Never throws; a null draft simply means the operator writes from scratch.
async function draftPersonalisation(pack, companyName, deps = defaultPersonaliseDeps) {
  try {
    const text = await deps.llm([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: _facts(pack, companyName) },
    ]);
    const start = text.indexOf('{'), end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return { draft: null, model: deps.model };
    const parsed = JSON.parse(text.slice(start, end + 1));
    const overview = typeof parsed?.overview === 'string' ? parsed.overview.trim().slice(0, MAX_OVERVIEW) : '';
    if (!overview) return { draft: null, model: deps.model };
    const moduleIntros = {};
    for (const m of pack.modules) {
      const t = parsed.moduleIntros?.[m.slug];
      if (typeof t === 'string' && t.trim()) moduleIntros[m.slug] = t.trim().slice(0, MAX_INTRO);
    }
    return { draft: { overview, moduleIntros }, model: deps.model };
  } catch {
    return { draft: null, model: deps.model };
  }
}

module.exports = { draftPersonalisation, defaultPersonaliseDeps };
