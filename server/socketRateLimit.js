// Pure per-socket FIXED-window rate limiter for agent socket events.
// `buckets` is a plain object owned by one socket (e.g. socket.data._rl).
// Returns true when this call EXCEEDS `max` within `windowMs` (caller should drop
// the event), false when it is allowed. Fixed-window reset keyed on `now` — it can
// admit up to 2*max across an adjacent boundary, which is fine for flood-blunting.
function rateLimit(buckets, key, now, max, windowMs) {
  const b = buckets[key];
  if (!b || now > b.reset) {
    buckets[key] = { count: 1, reset: now + windowMs };
    return false;
  }
  b.count += 1;
  return b.count > max;
}

module.exports = { rateLimit };
