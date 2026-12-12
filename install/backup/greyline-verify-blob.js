#!/usr/bin/env node
'use strict';
// Fail-LOUD verifier for a greyline.json blob. Decrypts with DB_KEY and parses
// JSON; exits non-zero on ANY problem. Re-implements the GCM format on purpose:
// server/db.js is deliberately lenient (logs + starts fresh on a bad file), so
// it cannot serve as a verifier. Format: base64( iv[12] | tag[16] | ct ), AES-256-GCM,
// key = sha256(DB_KEY).
const crypto = require('crypto');
const fs = require('fs');
const file = process.argv[2];
const rawKey = process.env.DB_KEY || process.env.API_KEY;
if (!file || !rawKey) { console.error('usage: DB_KEY=… greyline-verify-blob.js <file>'); process.exit(2); }
try {
  const key = crypto.createHash('sha256').update(rawKey).digest();
  const buf = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
  const iv = buf.subarray(0, 12), tag = buf.subarray(12, 28), ct = buf.subarray(28);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  const pt = d.update(ct, undefined, 'utf8') + d.final('utf8');
  JSON.parse(pt);
  console.log('[verify-blob] OK — decrypts and parses as JSON');
  process.exit(0);
} catch (e) { console.error('[verify-blob] FAILED:', e.message); process.exit(1); }
