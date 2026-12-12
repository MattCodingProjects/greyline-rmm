import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('./operatorSigning', () => ({
  getEnrolledKey: vi.fn(),
  signEnvelope: vi.fn(async () => 'SIGB64'),
}))

import { getEnrolledKey, signEnvelope } from './operatorSigning'
import { buildOperatorProvenance, signedActionBody } from './operatorDispatch'

const mockGetKey = getEnrolledKey as unknown as ReturnType<typeof vi.fn>
const mockSign = signEnvelope as unknown as ReturnType<typeof vi.fn>

beforeEach(() => { mockGetKey.mockReset(); mockSign.mockReset(); mockSign.mockResolvedValue('SIGB64') })

describe('buildOperatorProvenance', () => {
  it('returns actionId + operator provenance when a key is enrolled', async () => {
    mockGetKey.mockResolvedValue({ keyId: 'op1', privateKey: {} })
    const out = await buildOperatorProvenance('dev-1', 'flush_dns', {})
    expect(out).not.toBeNull()
    expect(typeof out!.actionId).toBe('string')
    expect(out!.provenance).toMatchObject({ signer: 'operator', keyId: 'op1', sig: 'SIGB64' })
    expect(out!.provenance.issuedAt).toEqual(expect.any(Number))
  })

  it('signs the canonical envelope shape (actionId/clientId/type/payload/issuedAt/keyId)', async () => {
    mockGetKey.mockResolvedValue({ keyId: 'op1', privateKey: {} })
    const out = await buildOperatorProvenance('dev-1', 'flush_dns', { a: 1 })
    const envelope = mockSign.mock.calls[0][0]
    expect(envelope).toEqual({
      actionId: out!.actionId,
      clientId: 'dev-1',
      type: 'flush_dns',
      payload: { a: 1 },
      issuedAt: out!.provenance.issuedAt,
      keyId: 'op1',
    })
  })

  it('returns null when no key is enrolled', async () => {
    mockGetKey.mockResolvedValue(null)
    expect(await buildOperatorProvenance('dev-1', 'flush_dns', {})).toBeNull()
  })

  it('returns null (never throws) when signing fails', async () => {
    mockGetKey.mockResolvedValue({ keyId: 'op1', privateKey: {} })
    mockSign.mockRejectedValue(new Error('subtle.sign blew up'))
    expect(await buildOperatorProvenance('dev-1', 'flush_dns', {})).toBeNull()
  })
})

describe('signedActionBody', () => {
  it('builds a bare body (clientId/type/payload/extra) when no key is enrolled', async () => {
    mockGetKey.mockResolvedValue(null)
    const body = await signedActionBody('c-1', 'list_processes', {}, { wait: true })
    expect(body).toEqual({ clientId: 'c-1', type: 'list_processes', payload: {}, wait: true })
  })

  it('attaches actionId + provenance when a key is enrolled', async () => {
    mockGetKey.mockResolvedValue({ keyId: 'op1', privateKey: {} })
    const body = await signedActionBody('c-1', 'kill_process', { pid: 42 }, { wait: true })
    expect(body.clientId).toBe('c-1')
    expect(body.type).toBe('kill_process')
    expect(body.payload).toEqual({ pid: 42 })
    expect(body.wait).toBe(true)
    expect(typeof body.actionId).toBe('string')
    expect(body.provenance).toMatchObject({ signer: 'operator', keyId: 'op1', sig: 'SIGB64' })
  })
})
