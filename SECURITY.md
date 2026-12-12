# Security — Greyline Monitor

## Reporting

If you find a vulnerability, email ops@example.com with details. Do not open a public GitHub issue.

## Credential rotation checklist

Run through this list on first deploy AND at least annually (or sooner on suspected compromise).

### SMTP / Gmail app password

The audit on 2026-04-15 found the Gmail app password stored in plaintext in `server/.env`. Treat any such password as potentially exposed.

1. Google Account → Security → App passwords: generate a new app password for "greyline-monitor".
2. Revoke the old one from the same screen.
3. Update `SMTP_PASS` in `server/.env`.
4. Restart the server. Send a test alert to confirm delivery (e.g., lower a threshold temporarily).

### DB_KEY

`DB_KEY` is the AES-256 key that encrypts `greyline.json` at rest. Rotation requires re-encrypting the DB file:

1. Stop the server.
2. Back up `greyline.json`.
3. Decrypt with the OLD key, then encrypt with the NEW key. A one-off script (copy the encrypt/decrypt helpers from `server/db.js`):
   ```js
   // rotate-db-key.js
   const fs = require('fs');
   const crypto = require('crypto');
   const OLD = crypto.createHash('sha256').update(process.env.OLD_DB_KEY).digest();
   const NEW = crypto.createHash('sha256').update(process.env.NEW_DB_KEY).digest();
   function decrypt(b64, key) { /* copy from server/db.js */ }
   function encrypt(pt, key) { /* copy from server/db.js */ }
   const pt = decrypt(fs.readFileSync('greyline.json', 'utf8').trim(), OLD);
   fs.writeFileSync('greyline.json', encrypt(pt, NEW));
   ```
4. Set `DB_KEY` in `.env` to the new value. Restart.

### AGENT_KEY

The agent bootstrap key. After Phase 2, enrolled agents authenticate via per-agent `AGENT_TOKEN` records, so rotating `AGENT_KEY` only affects **new** enrollments.

1. Generate a new value: `openssl rand -hex 32`.
2. Update `AGENT_KEY` in `server/.env`. Restart.
3. Update install docs / new-agent `.env` templates with the new key.
4. Existing agents continue to work unchanged.

### Revoking an agent

```
curl -X DELETE -b "sid=<admin-session>" https://monitor.example.com/api/agents/tokens/<token-id>
```

Token IDs live in `greyline.json.agentTokens` (future work: admin UI for this).

### Admin passwords

1. Add a new admin via `node seed-admin.js`.
2. Delete the compromised user entry from `greyline.json.users`.
3. (Future: a password-change endpoint and an invalidate-all-sessions route.)
