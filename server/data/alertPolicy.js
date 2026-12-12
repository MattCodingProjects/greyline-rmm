// Per-type notification policy for END-USER-DEVICE threat_alerts (non-PSR).
// PSR categories (server/ransomware) have their own (clientId, kind, service)
// dedup + staleness reaper and never consult this map.
//
//   event  — each distinct occurrence is news (dedup by detail, capped/day):
//            a second crash while the first alert is still open must notify.
//   remind — persistent CRITICAL security posture: once-until-resolved PLUS a
//            daily reminder email while the alert stays open.
//   once   — default: one alert per issue until a technician resolves it
//            (the 2026-07-08 alert-storm fix behavior).
//
// Spec: docs/superpowers/specs/2026-07-12-alert-notification-policy-design.md

const EVENT_TYPES = new Set([
  'Unexpected Shutdown',
  'Malware Process Detected',
]);

const REMIND_TYPES = new Set([
  'Firewall Disabled',
  'Antivirus Not Active',
  'Gatekeeper Disabled',
  'XProtect Not Found',
]);

function policyFor(type) {
  if (type != null && EVENT_TYPES.has(type)) return 'event';
  if (type != null && REMIND_TYPES.has(type)) return 'remind';
  return 'once';
}

module.exports = { policyFor, EVENT_TYPES, REMIND_TYPES };
