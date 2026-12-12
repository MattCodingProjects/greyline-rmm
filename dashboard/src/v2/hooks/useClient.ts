import { useMemo } from 'react'
import { useFleet } from '../providers/FleetProvider'

export function useClient(id: string | undefined) {
  const { state } = useFleet()
  return useMemo(
    () => (id ? state.clients.find(c => c.id === id) ?? null : null),
    [state, id],
  )
}

export function useCompany(slugOrId: string | undefined) {
  const { state } = useFleet()
  return useMemo(
    () => (slugOrId ? state.companies.find(c => c.id === slugOrId) ?? null : null),
    [state, slugOrId],
  )
}
