import { describe, it, expect } from 'vitest'
import { selectUnassignedDevices } from './selectors'
import { initialFleetState } from '../providers/fleetReducer'

const base = { ...initialFleetState }

describe('selectUnassignedDevices', () => {
  it('returns clients with no companyId (missing, empty, or undefined)', () => {
    const state = { ...base, clients: [
      { id: 'a' },
      { id: 'b', companyId: '' },
      { id: 'c', companyId: 'co-1' },
    ] }
    const ids = selectUnassignedDevices(state).map(c => c.id)
    expect(ids).toEqual(['a', 'b'])
  })

  it('returns [] when all assigned', () => {
    const state = { ...base, clients: [{ id: 'a', companyId: 'co-1' }] }
    expect(selectUnassignedDevices(state)).toEqual([])
  })
})
