const { createHash } = require('node:crypto');

// Normalize volatile tokens out of the message before hashing (L2) so a re-scan
// whose only difference is an embedded scan timestamp / whitespace does not
// change the fingerprint (which would falsely resolve+recreate the finding and
// wipe its remediation status). Version strings are deliberately KEPT — a
// different version is a genuinely different finding. Known residual limitation:
// a device hostname embedded in the message still drifts if reverse-DNS flaps.
function _stableMessage(message) {
  return String(message)
    .replace(/\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?/g, '<date>')
    .replace(/\s+/g, ' ')
    .trim();
}

function fingerprint(deviceIp, category, message) {
  return createHash('sha256').update(`${deviceIp ?? ''}|${category}|${_stableMessage(message)}`).digest('hex');
}

function extractCve(message) {
  const m = message.match(/CVE-\d{4}-\d{4,7}/i);
  return m ? m[0].toUpperCase() : null;
}

function extractCvss(recommendation) {
  const m = recommendation.match(/CVSS\s+(\d{1,2}(?:\.\d)?)/i);
  return m ? Number(m[1]) : null;
}

function deriveTitle(message) {
  const firstClause = message.split(/\s+(?:affects|on)\s+/i)[0].trim();
  return firstClause.length > 80 ? `${firstClause.slice(0, 77)}...` : firstClause;
}

module.exports = { fingerprint, extractCve, extractCvss, deriveTitle };
