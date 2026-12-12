import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { timeAgo } from './timeAgo'

const NOW = 1_700_000_000_000

describe('timeAgo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns the default empty label for non-finite or non-positive input', () => {
    expect(timeAgo(null)).toBe('—')
    expect(timeAgo(undefined)).toBe('—')
    expect(timeAgo(0)).toBe('—')
    expect(timeAgo(-5)).toBe('—')
    expect(timeAgo('not a number')).toBe('—')
  })

  it('honours a custom empty label', () => {
    expect(timeAgo(null, 'Never scanned')).toBe('Never scanned')
  })

  it('coerces numeric strings', () => {
    expect(timeAgo(String(NOW - 5_000))).toBe('5s ago')
  })

  it('clamps future timestamps to 0s', () => {
    expect(timeAgo(NOW + 10_000)).toBe('0s ago')
  })

  it('formats seconds, minutes, hours, and days', () => {
    expect(timeAgo(NOW - 30_000)).toBe('30s ago')
    expect(timeAgo(NOW - 5 * 60_000)).toBe('5m ago')
    expect(timeAgo(NOW - 3 * 3_600_000)).toBe('3h ago')
    expect(timeAgo(NOW - 2 * 86_400_000)).toBe('2d ago')
  })
})
