import { useMemo } from 'react'
import { useFleet } from '../providers/FleetProvider'
import { selectCompaniesWithSeverity } from './selectors'

export function useCompanies() {
  const { state } = useFleet()
  return useMemo(() => selectCompaniesWithSeverity(state), [state])
}
