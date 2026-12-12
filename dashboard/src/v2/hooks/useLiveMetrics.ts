import { useFleet } from '../providers/FleetProvider'

export function useLiveMetrics(clientId: string | undefined) {
  const { state } = useFleet()
  if (!clientId) return null
  return state.liveMetrics[clientId] ?? null
}
