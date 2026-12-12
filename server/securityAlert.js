/**
 * Security alerting: turns selected audit events into real-time emails.
 * Hooked from audit.js. Pure side effect — never throws into the caller.
 */

// Audit actions that warrant a security email. Everything else is ignored.
const ALERT_ACTIONS = new Set([
  'login_failure',
  'login_mfa_failure',
  'action.denied',
  'agent_enroll_success',
  'agent_enroll_failure',
  'agent_token_revoked',
  'mfa_disabled',
]);

const HINTS = {
  login_failure: 'A login attempt failed (wrong password or unknown user).',
  login_mfa_failure: 'A valid password was followed by a failed MFA code.',
  'action.denied': 'A remote action was blocked by authorization (device not owned by the caller).',
  agent_enroll_success: 'A new agent enrolled on the fleet — confirm this was expected.',
  agent_enroll_failure: 'An agent enrollment attempt failed (bad enrollment key).',
  agent_token_revoked: 'An agent token was revoked.',
  mfa_disabled: 'An operator disabled MFA on their account.',
};

const _parsedCooldown = parseInt(process.env.SECURITY_ALERT_COOLDOWN_MS, 10);
const COOLDOWN_MS = (!Number.isNaN(_parsedCooldown) && _parsedCooldown > 0) ? _parsedCooldown : 30 * 60 * 1000;
const _cooldowns = {}; // { "action:actor": timestamp }

// Test seam: default sender delegates to email.js; overridable in tests.
let _send = (payload) => require('./email').sendSecurityAlert(payload);
function _setSender(fn) { _send = fn; }

function _actor(entry) {
  // audit.js stamps anonymous (unauthenticated) events with the literal
  // userId 'anonymous'. Keying the cooldown on that would collapse EVERY source
  // onto one key, so a single tripped failure silences fleet-wide brute-force
  // alerts. Fall through to the (trust-proxy-derived, non-forgeable) req.ip so
  // distinct sources stay distinct. Real authenticated users still key on their
  // stable email/id.
  if (entry.userEmail) return entry.userEmail;
  if (entry.userId && entry.userId !== 'anonymous') return entry.userId;
  return entry.ip || 'unknown';
}

/**
 * If `action` is security-relevant and not on cooldown, fire an email.
 * @param {string} action  audit action name
 * @param {object} entry   the parsed audit entry { ts, userId, userEmail, ip, method, path, detail }
 */
function maybeAlert(action, entry) {
  if (!ALERT_ACTIONS.has(action)) return;

  const actor = _actor(entry);
  const key = `${action}:${actor}`;
  const last = _cooldowns[key];
  if (last && (Date.now() - last) < COOLDOWN_MS) return;
  _cooldowns[key] = Date.now();

  const subject = `[security] ${action} — ${actor}`;
  const text = [
    HINTS[action] || 'Security event.',
    '',
    `Action:   ${action}`,
    `Actor:    ${actor}`,
    `IP:       ${entry.ip || '—'}`,
    `Path:     ${[entry.method, entry.path].filter(Boolean).join(' ') || '—'}`,
    `Detail:   ${entry.detail || '—'}`,
    `Time:     ${entry.ts}`,
    '',
    '—',
    'Greyline Monitor — security alert',
  ].join('\n');

  Promise.resolve(_send({ subject, text })).catch(() => {});
}

module.exports = { maybeAlert, ALERT_ACTIONS, _setSender };
