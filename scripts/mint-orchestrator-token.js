#!/usr/bin/env node
/**
 * Mint a per-tenant orchestrator token for one company.
 *
 * Usage:
 *   cd server && node ../scripts/mint-orchestrator-token.js <companyId> [label]
 *
 * Prints the plaintext token ONCE plus a paste-ready MONITOR_ORCHESTRATOR_TOKENS
 * map entry for PSR's .env. Only the SHA-256 hash is stored in greyline.json.
 */

const path = require('node:path');

try {
  require(path.join(__dirname, '..', 'server', 'node_modules', 'dotenv')).config();
} catch {
  // dotenv optional — test environments set env vars directly
}
const db = require(path.join(__dirname, '..', 'server', 'db.js'));
const { generateAgentToken, hashAgentToken } = require(path.join(__dirname, '..', 'server', 'auth.js'));

/**
 * @param {{ companyId: string, label?: string }} opts
 * @returns {{ token: string, rec: object }}
 */
function mintOrchestratorToken({ companyId, label = null }) {
  if (!companyId || typeof companyId !== 'string') {
    throw new Error('companyId is required');
  }
  const token = generateAgentToken();
  const rec = db.createOrchestratorToken({ companyId, tokenHash: hashAgentToken(token), label });
  return { token, rec };
}

if (require.main === module) {
  const [, , companyId, label] = process.argv;
  if (!companyId) {
    console.error('Usage: node scripts/mint-orchestrator-token.js <companyId> [label]');
    process.exit(1);
  }
  const company = db.getCompany(companyId);
  if (!company) {
    console.error(`[warn] no company with id "${companyId}" exists yet — minting anyway`);
  }
  const { token, rec } = mintOrchestratorToken({ companyId, label: label || null });
  console.log(`\nMinted orchestrator token for company ${companyId}${company ? ` (${company.name})` : ''}`);
  console.log(`  tokenId: ${rec.id}`);
  console.log(`  label:   ${rec.label || '(none)'}`);
  console.log(`\nPlaintext token (shown ONCE — store it now):\n  ${token}`);
  console.log(`\nPaste-ready PSR MONITOR_ORCHESTRATOR_TOKENS entry:`);
  console.log(`  "${companyId}": "${token}"`);
}

module.exports = { mintOrchestratorToken };
