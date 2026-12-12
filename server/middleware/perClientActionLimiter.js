const CAPS = {
  reboot: { max: 1, windowMs: 60 * 60 * 1000 },
  restart_service: { max: 10, windowMs: 60 * 60 * 1000 },
  kill_process: { max: 60, windowMs: 60 * 60 * 1000 },
  update_app: { max: 30, windowMs: 60 * 60 * 1000 },
  update_all: { max: 5, windowMs: 60 * 60 * 1000 },
  reset_printing_system: { max: 5, windowMs: 60 * 60 * 1000 },
  restart_audio: { max: 10, windowMs: 60 * 60 * 1000 },
  diagnose: { max: 60, windowMs: 60 * 60 * 1000 },
  server_diagnostics: { max: 60, windowMs: 60 * 60 * 1000 },
  disk_cleanup: { max: 6, windowMs: 60 * 60 * 1000 },
  restart_service_tree: { max: 10, windowMs: 60 * 60 * 1000 },
  recycle_app_pool: { max: 20, windowMs: 60 * 60 * 1000 },
  iisreset: { max: 2, windowMs: 60 * 60 * 1000 },
  backup_run: { max: 24, windowMs: 60 * 60 * 1000 },
  backup_snapshots: { max: 60, windowMs: 60 * 60 * 1000 },
  backup_test_restore: { max: 5, windowMs: 60 * 60 * 1000 },
  backup_restore: { max: 5, windowMs: 60 * 60 * 1000 },
  isolate_host: { max: 5, windowMs: 60 * 60 * 1000 },
  release_host: { max: 10, windowMs: 60 * 60 * 1000 },
  kill_encryptor: { max: 10, windowMs: 60 * 60 * 1000 },
  backup_restore_in_place: { max: 3, windowMs: 60 * 60 * 1000 },
  ransomware_rescan: { max: 30, windowMs: 60 * 60 * 1000 },
};

const buckets = new Map();

// Longest cap window — a bucket with no timestamp newer than this is dead weight.
const MAX_WINDOW_MS = Math.max(...Object.values(CAPS).map(c => c.windowMs));
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
let _lastSweep = 0;

function _key(clientId, actionType) {
  return `${clientId}:${actionType}`;
}

// Drop any bucket whose timestamps are all older than that action's window.
// Without this the Map only ever grows: each (client,type) seen once keeps a key
// forever. Callers dispatch to a bounded set of real clients (checkLimit now runs
// AFTER authz in routes/actions.js, so unknown clientIds never reach here), but
// this bounds the map even under churn (devices decommissioned, etc.).
function _sweep(now = Date.now()) {
  for (const [key, arr] of buckets) {
    const type = key.slice(key.lastIndexOf(':') + 1);
    const windowMs = CAPS[type]?.windowMs ?? MAX_WINDOW_MS;
    if (!arr.some(ts => now - ts < windowMs)) buckets.delete(key);
  }
  _lastSweep = now;
}

function check(clientId, actionType, now = Date.now()) {
  const cap = CAPS[actionType];
  if (!cap) return { ok: true }; // uncapped types never allocate a bucket

  if (now - _lastSweep > SWEEP_INTERVAL_MS) _sweep(now); // throttled, no timers

  const key = _key(clientId, actionType);
  const arr = buckets.get(key) || [];
  const fresh = arr.filter(ts => now - ts < cap.windowMs);
  if (fresh.length >= cap.max) {
    const retryAfterSeconds = Math.ceil((cap.windowMs - (now - fresh[0])) / 1000);
    buckets.set(key, fresh);
    return { ok: false, retryAfterSeconds, cap };
  }
  fresh.push(now);
  buckets.set(key, fresh);
  return { ok: true };
}

function _resetForTests() {
  buckets.clear();
  _lastSweep = 0;
}

function _bucketCount() {
  return buckets.size;
}

module.exports = { check, _resetForTests, _sweep, _bucketCount };
