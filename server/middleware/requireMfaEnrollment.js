// Mandatory-MFA gate for interactive human accounts.
//
// An admin/operator who has not enrolled a second factor gets a RESTRICTED
// session: every fleet route under /api is blocked with 403 until they enrol.
// The enrolment endpoints live under /api/auth/* (mounted BEFORE this middleware
// in index.js) so they stay reachable. The orchestrator service role (bearer
// token) is excluded — it cannot enrol a TOTP factor and must never be locked out.
//
// Enforcement is gated so it never breaks non-MFA tests and gives operators an
// env kill-switch in case of lockout:
//   ENFORCE_ADMIN_MFA=true   -> always on
//   ENFORCE_ADMIN_MFA=false  -> always off
//   unset                    -> on, except when NODE_ENV === 'test'
const ENFORCED_ROLES = new Set(['admin', 'operator']);

// Re-reads process.env on every call so the kill-switch takes effect without a server restart.
function enforcementEnabled() {
  if (process.env.ENFORCE_ADMIN_MFA === 'true') return true;
  if (process.env.ENFORCE_ADMIN_MFA === 'false') return false;
  return process.env.NODE_ENV !== 'test';
}

// True when enforcement is active AND this user is an enforced human role
// that has not yet enrolled MFA. Shared by the HTTP middleware and the
// dashboard websocket auth so both planes apply the identical rule.
function mfaEnrollmentRequired(user) {
  if (!enforcementEnabled()) return false;
  return !!user && ENFORCED_ROLES.has(user.role) && user.mfaEnabled !== true;
}

module.exports = function requireMfaEnrollment(req, res, next) {
  if (mfaEnrollmentRequired(req.user)) {
    return res.status(403).json({ error: 'MFA enrollment required', code: 'mfa_enrollment_required' });
  }
  return next();
};
module.exports.mfaEnrollmentRequired = mfaEnrollmentRequired;
module.exports.enforcementEnabled = enforcementEnabled;
