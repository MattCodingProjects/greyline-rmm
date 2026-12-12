// Single source of truth for a signal's display title. Used by both
// correlate.buildTitle (incident titles) and hydrate (signal rows) so the two
// renderings of the same signal can never drift apart.
function signalTitle(kind, record, db) {
  if (kind === 'endpoint_alert') {
    const client = db.getClient(record.client_id);
    return `${record.kind || record.type || 'Endpoint alert'} — ${client?.name || record.client_id}`;
  }
  if (kind === 'email_threat') {
    return `${record.type || 'Email threat'} (${record.action}) → ${record.recipient}`;
  }
  if (kind === 'vuln_finding') {
    return record.title || 'Vulnerability finding';
  }
  if (kind === 'edr_alert') {
    return `${record.title || 'EDR alert'} — ${record.deviceName || record.user || 'unknown device'}`;
  }
  return 'Security incident';
}

module.exports = { signalTitle };
