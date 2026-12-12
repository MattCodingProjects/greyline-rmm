import { describe, it, expect } from 'vitest'
import { mfaRequiredForRole } from './mfaPolicy'

describe('mfaRequiredForRole', () => {
  it('requires MFA for admin and operator', () => {
    expect(mfaRequiredForRole('admin')).toBe(true)
    expect(mfaRequiredForRole('operator')).toBe(true)
  })
  it('does not require MFA for other or undefined roles', () => {
    expect(mfaRequiredForRole('orchestrator')).toBe(false)
    expect(mfaRequiredForRole('viewer')).toBe(false)
    expect(mfaRequiredForRole(undefined)).toBe(false)
  })
})
