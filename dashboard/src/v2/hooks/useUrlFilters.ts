// Barrel for the per-route URL-filter hooks. Each list view's filter logic now
// lives in its own file; this re-export keeps existing import paths stable.
//
//   useDebouncedSearchParam  → ./useDebouncedSearchParam  (shared primitive)
//   convertRangeToSince      → ./filterRange              (shared time-range)
//   useUrlFilters            → ./useAlertsUrlFilters       (Alerts list)
//   useActionsUrlFilters     → ./useActionsUrlFilters      (Actions list)
//   useCustomersUrlFilters   → ./useCustomersUrlFilters    (Customers list)

export { useDebouncedSearchParam, Q_DEBOUNCE_MS } from './useDebouncedSearchParam'
export { convertRangeToSince } from './filterRange'
export type { AlertsListRange } from './filterRange'

export { useUrlFilters } from './useAlertsUrlFilters'
export type { AlertsListFilter } from './useAlertsUrlFilters'

export { useActionsUrlFilters } from './useActionsUrlFilters'
export type { ActionsFilter } from './useActionsUrlFilters'

export { useCustomersUrlFilters } from './useCustomersUrlFilters'
export type { CustomersFilter } from './useCustomersUrlFilters'
