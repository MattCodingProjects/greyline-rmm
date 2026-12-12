import { describe, it, expect } from 'vitest'
import { alertClientId } from './alertClientId'
import type { Alert } from '../providers/fleetReducer'

describe('alertClientId', () => {
  it('prefers clientId, falls back to client_id', () => {
    expect(alertClientId({ clientId: 'c-1' } as unknown as Alert)).toBe('c-1')
    expect(alertClientId({ client_id: 'c-2' } as unknown as Alert)).toBe('c-2')
    expect(alertClientId({} as unknown as Alert)).toBeUndefined()
  })
})
