// Per-client backup credentials (restic password + APPEND-ONLY R2 keys), loaded
// from a gitignored JSON file. Deliberately separate from the client record so
// secrets never reach getClient/getAllClients/client_list or the dashboard.
// Cache is invalidated by file mtime, so rotating the secrets file propagates
// without a server restart.
const fs = require('node:fs');

let _cache = null;
let _cacheFile = null;
let _cacheMtimeMs = null;

function _load() {
  const file = process.env.BACKUP_SECRETS_FILE;
  if (!file) { _cache = {}; _cacheFile = null; _cacheMtimeMs = null; return _cache; }
  let mtimeMs = null;
  try { mtimeMs = fs.statSync(file).mtimeMs; }
  catch { _cache = {}; _cacheFile = file; _cacheMtimeMs = null; return _cache; }
  if (_cache && _cacheFile === file && _cacheMtimeMs === mtimeMs) return _cache;
  try {
    _cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.warn('[backupSecrets] load failed:', e.message);
    _cache = {};
  }
  _cacheFile = file;
  _cacheMtimeMs = mtimeMs;
  return _cache;
}

function getBackupSecrets(clientId) {
  const creds = _load()[clientId];
  return creds ? { ...creds } : null; // copy — never hand out the cached reference
}

function _resetForTests() { _cache = null; _cacheFile = null; _cacheMtimeMs = null; }

module.exports = { getBackupSecrets, _resetForTests };
