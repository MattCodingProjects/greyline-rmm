// Time-range filter shared by the Alerts and Actions list views.
// Named `AlertsListRange` for historical reasons (the Alerts view introduced it);
// re-exported from useUrlFilters for backward-compatible imports.
export type AlertsListRange = '1h' | '24h' | '7d' | '30d' | 'all'

export function convertRangeToSince(range: AlertsListRange, nowMs: number = Date.now()): number | undefined {
  switch (range) {
    case '1h':  return nowMs - 60 * 60 * 1000
    case '24h': return nowMs - 24 * 60 * 60 * 1000
    case '7d':  return nowMs - 7 * 24 * 60 * 60 * 1000
    case '30d': return nowMs - 30 * 24 * 60 * 60 * 1000
    case 'all': return undefined
  }
}
