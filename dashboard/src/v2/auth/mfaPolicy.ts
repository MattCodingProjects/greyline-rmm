// Interactive human roles for which MFA is mandatory. Must match the server's
// ENFORCED_ROLES in server/middleware/requireMfaEnrollment.js.
const MFA_REQUIRED_ROLES = new Set(['admin', 'operator'])

export function mfaRequiredForRole(role: string | undefined): boolean {
  return role !== undefined && MFA_REQUIRED_ROLES.has(role)
}
