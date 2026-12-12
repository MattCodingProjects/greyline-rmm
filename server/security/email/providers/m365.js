function s(v) { return typeof v === 'string' ? v : ''; }

const ACTION_MAP = { blocked: 'blocked', quarantined: 'quarantined', junked: 'quarantined', delivered: 'delivered' };

// Priority-ordered: Defender's ThreatTypes can carry combined values ("Malware,Phish").
// Match the MOST severe category first so combined-tag malware is never downgraded to
// phishing (which would drop a non-delivered malware detection out of triage candidacy).
function mapType(threatTypes) {
  const t = s(threatTypes).toLowerCase();
  if (t.includes('malware')) return 'malware';
  if (t.includes('phish')) return 'phishing';
  if (t.includes('spoof') || t.includes('impersonation')) return 'spoof';
  return 'spam';
}
function mapAction(deliveryAction) {
  // An unmapped DeliveryAction must fail ALARMING (treated as delivered), not
  // safe (treated as blocked) — an unrecognized action from the provider is
  // exactly the case where we can't assume the threat was actually stopped.
  return ACTION_MAP[s(deliveryAction).toLowerCase()] || 'delivered';
}
function deriveSeverity(type, action) {
  if (type === 'malware') return 'CRITICAL';
  if ((type === 'phishing' || type === 'spoof') && action === 'delivered') return 'CRITICAL';
  if (type === 'phishing' || type === 'spoof') return 'WARNING';
  return 'INFO';
}

function mapM365Events(payload) {
  return payload.events
    // An EmailEvents export can include clean mail with no ThreatTypes — skip it
    // rather than mapping it into a fabricated "threat" event.
    .filter((r) => s(r.ThreatTypes).trim() !== '')
    .map((r) => {
      const type = mapType(r.ThreatTypes);
      const action = mapAction(r.DeliveryAction);
      return {
        externalId: s(r.NetworkMessageId),
        type,
        severity: deriveSeverity(type, action),
        sender: s(r.SenderFromAddress),
        recipient: s(r.RecipientEmailAddress),
        subject: s(r.Subject),
        action,
        detectedAt: Number.isNaN(Date.parse(s(r.Timestamp))) ? Date.now() : Date.parse(s(r.Timestamp)),
        provider: 'm365',
      };
    });
}

// Candidate for AI triage: anything that got through, any malware, or user-reported.
// Routine blocked/quarantined spam is logged untriaged to bound LLM cost.
function isTriageCandidate(event) {
  if (event.type === 'user_reported') return true;
  if (event.type === 'malware') return true;
  if ((event.type === 'phishing' || event.type === 'spoof') && event.action === 'delivered') return true;
  return false;
}

module.exports = { mapM365Events, isTriageCandidate };
