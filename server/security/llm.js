// Minimal OpenAI-compatible chat client. In production LLM_BASE_URL points at an
// Anthropic-compatible endpoint (same contract the CRM used). Throws on failure;
// callers (triage) catch and degrade — this must never be the reason ingest hangs.
function makeCallLlm({ fetchImpl, baseUrl, apiKey, model, timeoutMs = 15000 }) {
  return async function callLlm(messages) {
    if (!apiKey) throw new Error('LLM_API_KEY is not set');
    const res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages, temperature: 0.4, max_tokens: 600 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`LLM request failed: ${res.status} ${detail}`.trim());
    }
    const data = await res.json();
    return data.choices?.[0]?.message?.content ?? '';
  };
}

// Default instance wired from env + global fetch.
const callLlm = makeCallLlm({
  fetchImpl: (...a) => fetch(...a),
  baseUrl: process.env.LLM_BASE_URL || 'https://api.anthropic.com/v1',
  apiKey: process.env.LLM_API_KEY || '',
  model: process.env.LLM_MODEL || 'claude-haiku-4-5',
});

// Extract and parse the first {...} object from an LLM reply; null when the
// reply carries none or it is not valid JSON. All triage/assessment parsers
// share this so the extraction rule cannot drift between feeds.
function extractJsonObject(text) {
  try {
    const match = String(text).match(/\{[\s\S]*\}/);
    return match ? JSON.parse(match[0]) : null;
  } catch {
    return null;
  }
}

// Clamp an LLM-supplied confidence to an integer 0-100; anything non-numeric
// collapses to 0 (never trusted upward).
function clampConfidence(raw) {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0;
}

module.exports = { makeCallLlm, callLlm, extractJsonObject, clampConfidence };
