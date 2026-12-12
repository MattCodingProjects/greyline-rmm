import type { Alert } from '../providers/fleetReducer'

// An alert's device id, tolerating both camelCase and snake_case shapes from the API.
export function alertClientId(a: Alert): string | undefined {
  return (a.clientId as string | undefined) ?? (a.client_id as string | undefined)
}
