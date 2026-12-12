// Runs `worker` over `items` with at most `concurrency` in flight at once.
// Returns settled results in input order (never rejects), mirroring
// Promise.allSettled so callers can tally fulfilled vs rejected.
export async function promisePool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length)
  const limit = Math.max(1, Math.floor(concurrency))
  let next = 0

  async function run() {
    while (next < items.length) {
      const i = next++
      try {
        results[i] = { status: 'fulfilled', value: await worker(items[i], i) }
      } catch (reason) {
        results[i] = { status: 'rejected', reason }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return results
}
