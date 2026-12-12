// Shared async orchestration for the security ingest pipelines.

// Map `fn` over `items` with at most `limit` in flight, preserving order.
// Rolling pool: a free slot moves straight to the next item rather than
// waiting out the slowest member of a fixed batch.
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

// Serialize async runs per key: chain `fn` after whatever is already running
// for `key` in `chains` (a caller-owned Map), so two concurrent ingests for one
// company can never interleave. The stored tail swallows rejections so one
// failed run does not poison the chain; the returned promise still rejects to
// the caller.
//
// The key is released once ITS tail settles and nothing newer has been chained
// on, so `chains` tracks in-flight work rather than accumulating one permanent
// entry per company ever ingested. The identity check is load-bearing: a queued
// run replaces the tail, and dropping the key then would let a third run start
// concurrently with it.
function serializePerKey(chains, key, fn) {
  const run = (chains.get(key) || Promise.resolve()).catch(() => {}).then(fn);
  const tail = run.catch(() => {}).then(() => {
    if (chains.get(key) === tail) chains.delete(key);
  });
  chains.set(key, tail);
  return run;
}

module.exports = { mapWithConcurrency, serializePerKey };
