import { useMemo } from 'react'
import { useFleet } from '../providers/FleetProvider'
import { selectFleetSummary } from './selectors'

export function useFleetSummary() {
  const { state } = useFleet()
  return useMemo(() => selectFleetSummary(state), [state])
}
