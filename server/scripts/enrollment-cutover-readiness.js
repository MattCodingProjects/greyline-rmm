#!/usr/bin/env node
// Enrollment-code cutover readiness check (READ-ONLY). Run on the VPS from server/:
//
//   DB_FILE=/path/greyline.json DB_KEY=... node scripts/enrollment-cutover-readiness.js
//
// Reports whether it is safe to set ENFORCE_ENROLLMENT_CODES=1. When enforcement is
// on, NEW-device onboarding for a company requires a valid (non-revoked, non-expired,
// non-exhausted) enrollment code for that company. A company with no valid code cannot
// onboard a new device until one is generated (dashboard Security page). Already-
// enrolled, running agents are unaffected — they authenticate with their per-device
// AGENT_TOKEN, not the bootstrap key.
//
// Exit 0 = ready (every company covered, or none), Exit 1 = gaps found.
require('dotenv').config();

if (!process.env.DB_FILE || !process.env.DB_KEY) {
  console.error('refusing to run: DB_FILE and DB_KEY must both be set explicitly.');
  console.error('usage: DB_FILE=… DB_KEY=… node scripts/enrollment-cutover-readiness.js');
  process.exit(2);
}

const db = require('../db.js');
const ec = require('../enrollmentCodes.js');

const now = Date.now();
const companies = db.getAllCompanies();
const codes = db.listEnrollmentCodes(); // no codeHash; includes companyId, maxUses, usedCount, expiresAt, revoked

const validByCompany = new Map(); // companyId -> count of currently-valid codes
for (const c of codes) {
  if (ec.validateCodeRecord(c, now).ok) {
    validByCompany.set(c.companyId, (validByCompany.get(c.companyId) || 0) + 1);
  }
}

const covered = [];
const gaps = [];
for (const co of companies) {
  const n = validByCompany.get(co.id) || 0;
  (n > 0 ? covered : gaps).push({ id: co.id, name: co.name, validCodes: n });
}

const enforced = ['1', 'true'].includes((process.env.ENFORCE_ENROLLMENT_CODES || '').toLowerCase());
console.log(`ENFORCE_ENROLLMENT_CODES is currently: ${enforced ? 'ON' : 'off'}`);
console.log(`Companies: ${companies.length} | with a valid code: ${covered.length} | WITHOUT: ${gaps.length}`);
console.log('');

if (covered.length) {
  console.log('Covered (safe to onboard new devices under enforcement):');
  for (const c of covered) console.log(`  ✓ ${c.name} (${c.id}) — ${c.validCodes} valid code(s)`);
  console.log('');
}
if (gaps.length) {
  console.log('GAPS — no valid enrollment code; NEW-device onboarding would fail under enforcement:');
  for (const c of gaps) console.log(`  ✗ ${c.name} (${c.id})`);
  console.log('');
  console.log('Fix: generate a code per gapped company (dashboard Security page) BEFORE flipping the flag.');
  console.log('Running agents are NOT affected — this only gates NEW onboarding.');
  process.exit(1);
}

console.log(companies.length
  ? 'READY: every company has a valid enrollment code. Safe to set ENFORCE_ENROLLMENT_CODES=1.'
  : 'READY: no companies yet — nothing to gate.');
process.exit(0);
