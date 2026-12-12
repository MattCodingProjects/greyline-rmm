// server/security/reportText.js
// House style for CLIENT-FACING branded documents: no em-dashes (U+2014).
// Static report copy is hand-written without them; this transform is the
// deterministic floor for text we do not author — LLM narrative that reaches
// a client document. Applied to NAMED narrative fields at the document seams
// only, never as a blanket walk over a report payload: quoted evidence
// (email subjects, senders, scanner findings, incident titles) must stay
// byte-accurate to what was observed.
const EM_DASH = '\u2014';

function stripEmDashes(text) {
  if (typeof text !== 'string') return text;
  if (!text.includes(EM_DASH)) return text;
  if (text.trim() === EM_DASH) return '-';
  const ledWithDash = /^\s*\u2014/.test(text);
  let out = text
    .replace(/\s*\u2014\s*/g, ', ')
    // Artefacts the substitution above can create.
    .replace(/,\s*,/g, ',')     // 'a, , b'  -> 'a, b'
    .replace(/\s+,/g, ',')      // 'a ,b'    -> 'a,b'
    .replace(/,\s*([.,;:!?)\]])/g, '$1')  // 'fine,.' -> 'fine.'   '(note,)' -> '(note)'
    .replace(/,\s*$/, '');      // trailing  -> dropped
  if (ledWithDash) out = out.replace(/^\s*,\s*/, '');
  return out;
}

module.exports = { stripEmDashes };
