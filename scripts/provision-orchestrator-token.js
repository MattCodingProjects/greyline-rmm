#!/usr/bin/env node
/**
 * Provision a per-company orchestrator token against the LIVE monitor (no downtime).
 *
 * Usage:
 *   node scripts/provision-orchestrator-token.js <companyId | --all-missing> \
 *        [--label X] [--url http://127.0.0.1:3001] [--json]
 *
 * Auth: reads PROVISION_API_KEY from server/.env (or --key). Prints the plaintext
 * token ONCE plus paste-ready chatbot + PSR map entries. Writes no files.
 */
const path = require('node:path');
try {
  require(path.join(__dirname, '..', 'server', 'node_modules', 'dotenv'))
    .config({ path: path.join(__dirname, '..', 'server', '.env'), quiet: true });
} catch { /* dotenv optional — env may already be set */ }

function parseArgs(argv) {
  const args = {
    target: null,
    label: null,
    url: process.env.MONITOR_URL || 'http://127.0.0.1:3001',
    json: false,
    key: process.env.PROVISION_API_KEY || '',
  };
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--all-missing') args.target = '--all-missing';
    else if (a === '--json') args.json = true;
    else if (a === '--label') args.label = rest[++i];
    else if (a === '--url') args.url = rest[++i];
    else if (a === '--key') args.key = rest[++i];
    else if (!a.startsWith('--') && !args.target) args.target = a;
  }
  return args;
}

function formatProvisionOutput({ companyId, companyName, psrTenantId, token }) {
  const lines = [];
  lines.push(`Company: ${companyName} (${companyId})`);
  lines.push(`Orchestrator token (store it now — shown once):`);
  lines.push(`  ${token}`);
  lines.push('');
  if (psrTenantId) {
    lines.push(`Chatbot .env ORCHESTRATOR_TOKENS entry (keyed by PSR tenantId):`);
    lines.push(`  "${psrTenantId}": "${token}"`);
  } else {
    lines.push(`WARNING: No PSR tenant for this company yet — the chatbot cannot be keyed.`);
    lines.push(`         Re-run after PSR identity registration completes.`);
  }
  lines.push('');
  lines.push(`PSR .env MONITOR_ORCHESTRATOR_TOKENS entry (keyed by companyId; SINGLE-QUOTE the whole JSON):`);
  lines.push(`  "${companyId}": "${token}"`);
  lines.push('');
  lines.push(`Then restart greyline-chatbot (and greyline-psr if PSR autonomous serves this company).`);
  return lines.join('\n');
}

async function apiGet(base, key, pathname) {
  let r;
  try {
    r = await fetch(base + pathname, { headers: { Authorization: `Bearer ${key}` } });
  } catch (e) {
    throw new Error(`cannot reach monitor at ${base}: ${e.message}`);
  }
  if (!r.ok) throw new Error(`GET ${pathname} → HTTP ${r.status}: ${await r.text()}`);
  return r.json();
}

async function apiMint(base, key, companyId, label) {
  let r;
  try {
    r = await fetch(base + '/api/orchestrator-tokens', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId, label }),
    });
  } catch (e) {
    throw new Error(`cannot reach monitor at ${base}: ${e.message}`);
  }
  if (!r.ok) throw new Error(`mint ${companyId} → HTTP ${r.status}: ${await r.text()}`);
  return r.json();
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.target) {
    console.error('Usage: node scripts/provision-orchestrator-token.js <companyId | --all-missing> [--label X] [--url U] [--json]');
    process.exit(1);
  }
  if (!args.key) {
    console.error('PROVISION_API_KEY is not set (env, server/.env, or --key). Aborting.');
    process.exit(1);
  }

  let companyIds;
  if (args.target === '--all-missing') {
    const status = await apiGet(args.url, args.key, '/api/orchestrator-tokens/status');
    companyIds = status.companies.filter(c => c.needsProvisioning).map(c => c.companyId);
    if (companyIds.length === 0) { console.log('nothing to provision'); return; }
    console.log(`Provisioning ${companyIds.length} company(ies) that need a token...`);
  } else {
    companyIds = [args.target];
  }

  const results = [];
  for (const cid of companyIds) {
    const res = await apiMint(args.url, args.key, cid, args.label);
    results.push(res);
    if (!args.json) console.log('\n' + formatProvisionOutput(res) + '\n' + '─'.repeat(64));
  }
  if (args.json) console.log(JSON.stringify(results, null, 2));
}

if (require.main === module) {
  main().catch(e => { console.error('[provision] ' + e.message); process.exit(1); });
}

module.exports = { formatProvisionOutput, parseArgs };
