// Creates an ADMIN user whose password verifies through the REAL login route
// (POST /api/auth/login → routes/auth.js → auth.verifyPassword → bcrypt.compare).
//
// Findings (server/auth.js + server/routes/auth.js + server/seed-admin.js):
//   - Passwords are hashed with bcrypt, cost 12 (auth.js hashPassword = bcrypt.hash(plain, 12)).
//     bcrypt.hash() and bcrypt.hashSync() produce interchangeable hash strings (same
//     $2b$12$... format), and login always verifies via bcrypt.compare — so hashing
//     synchronously here (avoiding an async generator script) is exactly equivalent.
//   - db.createUser({ email, passwordHash, role, companyIds }) is the canonical
//     creation path (mirrors server/seed-admin.js, the only other production caller).
//     role defaults to 'admin' — pass it explicitly for clarity.
//   - MFA un-enrolled: createUser never sets mfaEnabled, so the field is left
//     undefined. routes/auth.js only branches into the MFA challenge when
//     `user.mfaEnabled === true`, so an unset field means login completes in one step.
const bcrypt = require('bcrypt');

const BCRYPT_COST = 12; // matches auth.js hashPassword

module.exports = function createUserCompat(db, email, password) {
  const passwordHash = bcrypt.hashSync(password, BCRYPT_COST);
  return db.createUser({ email, passwordHash, role: 'admin', companyIds: [] });
};
