import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { mapWithConcurrency, serializePerKey } = require('../security/concurrency.js');

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('mapWithConcurrency', () => {
  it('preserves order and caps in-flight work', async () => {
    let inFlight = 0, peak = 0;
    const out = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (n) => {
      inFlight++; peak = Math.max(peak, inFlight);
      await tick();
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50, 60]);
    expect(peak).toBeLessThanOrEqual(2);
  });
});

describe('serializePerKey', () => {
  it('serializes runs sharing a key', async () => {
    const chains = new Map();
    const order = [];
    const slow = serializePerKey(chains, 'co-A', async () => { await tick(); await tick(); order.push('first'); });
    const fast = serializePerKey(chains, 'co-A', async () => { order.push('second'); });
    await Promise.all([slow, fast]);
    expect(order).toEqual(['first', 'second']);
  });

  it('releases the key once its last run settles, so the map does not grow per company forever', async () => {
    const chains = new Map();
    await serializePerKey(chains, 'co-A', async () => 'done');
    await tick();
    expect(chains.has('co-A')).toBe(false);
    expect(chains.size).toBe(0);
  });

  it('releases the key after a REJECTED run too', async () => {
    const chains = new Map();
    await expect(serializePerKey(chains, 'co-A', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await tick();
    expect(chains.has('co-A')).toBe(false);
  });

  it('does not release a key that a queued run is still using', async () => {
    const chains = new Map();
    const first = serializePerKey(chains, 'co-A', async () => { await tick(); });
    const second = serializePerKey(chains, 'co-A', async () => { await tick(); await tick(); });
    await first;
    await tick();
    // The first run finishing must not drop the entry the second run is chained on.
    expect(chains.has('co-A')).toBe(true);
    await second;
    await tick();
    expect(chains.has('co-A')).toBe(false);
  });

  it('keeps different companies independent', async () => {
    const chains = new Map();
    await Promise.all([
      serializePerKey(chains, 'co-A', async () => { await tick(); }),
      serializePerKey(chains, 'co-B', async () => { await tick(); }),
    ]);
    await tick();
    expect(chains.size).toBe(0);
  });
});
