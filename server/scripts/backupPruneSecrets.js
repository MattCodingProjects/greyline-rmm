// Per-client DELETE-capable R2 credentials for the server-side prune job.
// Deliberately separate from backupSecrets.js (which holds the agent's append-only
// credentials) — this is the security spine of the append-only model: the agent
// can NEVER delete backups; only this loader's credentials can.
//
// Loaded from a gitignored JSON file pointed to by BACKUP_PRUNE_SECRETS_FILE.
// Cache is invalidated by file mtime, so rotating the secrets file propagates
// without a server restart.
const fs = require('node:fs');

let _cache = null;
let _cacheFile = null;
let _cacheMtimeMs = null;

function _load() {
  const file = process.env.BACKUP_PRUNE_SECRETS_FILE;
  if (!file) { _cache = {}; _cacheFile = null; _cacheMtimeMs = null; return _cache; }
  let mtimeMs = null;
  try { mtimeMs = fs.statSync(file).mtimeMs; }
  catch {
    console.warn('[backupPruneSecrets] BACKUP_PRUNE_SECRETS_FILE set but unreadable:', file);
    _cache = {}; _cacheFile = file; _cacheMtimeMs = null; return _cache;
  }
  if (_cache && _cacheFile === file && _cacheMtimeMs === mtimeMs) return _cache;
  try {
    _cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.warn('[backupPruneSecrets] load failed:', e.message);
    _cache = {};
  }
  _cacheFile = file;
  _cacheMtimeMs = mtimeMs;
  return _cache;
}

function getPruneSecrets(clientId) {
  const creds = _load()[clientId];
  return creds ? { ...creds } : null; // copy — never hand out the cached reference
}

function _resetForTests() { _cache = null; _cacheFile = null; _cacheMtimeMs = null; }

module.exports = { getPruneSecrets, _resetForTests };
