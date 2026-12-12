// In-memory nonce cache of recently-seen SIGNED action IDs, independent of the
// db action-history cap (MAX_ACTIONS=5000). Under high dispatch volume a signed
// actionId can be evicted from db.getActionById while still inside its staleness
// window, which would let a captured body be replayed. This cache closes that
// gap. Entries are pruned once older than the staleness window — anything older
// is already rejected by the issuedAt bound — so the map is bounded by
// dispatch-rate × window, not by total history.
const _seen = new Map(); // actionId -> issuedAt (ms)

function seenBefore(actionId) {
  return _seen.has(actionId);
}

function record(actionId, issuedAt) {
  _seen.set(actionId, Number(issuedAt) || 0);
}

// Drop entries older than maxAgeMs relative to `now`. Cheap to call on each
// signed dispatch since the map is window-bounded.
function prune(now, maxAgeMs) {
  for (const [id, ts] of _seen) {
    if (now - ts > maxAgeMs) _seen.delete(id);
  }
}

function _size() { return _seen.size; }
function _reset() { _seen.clear(); }

module.exports = { seenBefore, record, prune, _size, _reset };
