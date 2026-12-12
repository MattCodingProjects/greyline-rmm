import { describe, it, expect } from 'vitest'
import { promisePool } from './promisePool'

const tick = () => new Promise(r => setTimeout(r, 0))

describe('promisePool', () => {
  it('returns settled results in input order', async () => {
    const out = await promisePool([1, 2, 3, 4], 2, async n => n * 10)
    expect(out).toEqual([
      { status: 'fulfilled', value: 10 },
      { status: 'fulfilled', value: 20 },
      { status: 'fulfilled', value: 30 },
      { status: 'fulfilled', value: 40 },
    ])
  })

  it('captures rejections without failing the whole run', async () => {
    const out = await promisePool([1, 2, 3], 2, async n => {
      if (n === 2) throw new Error('boom')
      return n
    })
    expect(out[0]).toEqual({ status: 'fulfilled', value: 1 })
    expect(out[1].status).toBe('rejected')
    expect(out[2]).toEqual({ status: 'fulfilled', value: 3 })
  })

  it('never exceeds the concurrency limit', async () => {
    let inFlight = 0
    let maxInFlight = 0
    await promisePool(Array.from({ length: 20 }, (_, i) => i), 4, async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await tick()
      inFlight--
    })
    expect(maxInFlight).toBeLessThanOrEqual(4)
  })

  it('still processes every item when there are fewer than the limit', async () => {
    const seen: number[] = []
    await promisePool([5, 6], 8, async n => { seen.push(n) })
    expect(seen.sort()).toEqual([5, 6])
  })
})
