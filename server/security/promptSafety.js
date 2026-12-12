// server/security/promptSafety.js
// Neutralizes attacker-controlled free-text before it is interpolated into an
// LLM prompt, so the text cannot forge or close the
// `<<<UNTRUSTED SIGNAL TEXT … >>>` data fence and inject instructions.
// Used by every triage/assessment prompt that carries scanned banners, email
// subjects/senders, or vendor alert titles — all semi-attacker-controlled.
const MARKER_OPEN = '<<<UNTRUSTED SIGNAL TEXT';
const MARKER_CLOSE = '>>>';

// Collapse the exact fence tokens (3+ angle brackets) and the literal marker
// phrase so an untrusted value can neither open nor close a data fence, then
// bound the length so a single field cannot flood the prompt window.
function sanitizeUntrusted(text, max = 2000) {
  let s = String(text ?? '');
  s = s
    .replace(/<{3,}/g, '‹‹')
    .replace(/>{3,}/g, '››')
    .replace(/UNTRUSTED SIGNAL TEXT/gi, 'signal text');
  if (s.length > max) s = s.slice(0, max) + '…';
  return s;
}

// Wrap a single untrusted value in the data fence, sanitized so the value
// cannot break out of it.
function fenceUntrusted(text) {
  return `${MARKER_OPEN} ${sanitizeUntrusted(text)} ${MARKER_CLOSE}`;
}

module.exports = { sanitizeUntrusted, fenceUntrusted, MARKER_OPEN, MARKER_CLOSE };
