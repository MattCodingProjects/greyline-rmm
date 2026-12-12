import { useMemo } from 'react'
import { useFleet } from '../providers/FleetProvider'
import { selectAlerts, type AlertFilter } from './selectors'

export function useAlerts(filter: AlertFilter = {}) {
  const { state } = useFleet()
  const key = JSON.stringify(filter)
  return useMemo(() => selectAlerts(state, filter), [state, key])
}
