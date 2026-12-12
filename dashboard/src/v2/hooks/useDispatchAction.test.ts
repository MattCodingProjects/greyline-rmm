import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useDispatchAction } from './useDispatchAction'

vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))
vi.mock('../lib/operatorDispatch', () => ({
  buildOperatorProvenance: vi.fn(async () => null),
}))
import { apiFetch } from '../../api'
import { buildOperatorProvenance } from '../lib/operatorDispatch'
const mockFetch = apiFetch as unknown as ReturnType<typeof vi.fn>
const mockProv = buildOperatorProvenance as unknown as ReturnType<typeof vi.fn>

const ok = (body: object) => ({ ok: true, status: 200, json: async () => body })

beforeEach(() => { mockFetch.mockReset(); mockProv.mockReset(); mockProv.mockResolvedValue(null) })

describe('useDispatchAction', () => {
  it('POSTs the right body with wait:true and returns the result', async () => {
    mockFetch.mockResolvedValue(ok({ status: 'success', exitCode: 0, stdout: 'OK', stderr: '' }))
    const { result } = renderHook(() => useDispatchAction())
    let res: any
    await act(async () => {
      res = await result.current.dispatch({ clientIds: ['c-1'], type: 'disk_usage', payload: {}, wait: true })
    })
    expect(mockFetch).toHaveBeenCalledWith('/api/actions/', expect.objectContaining({ method: 'POST' }))
    const body = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body).toEqual({ clientId: 'c-1', type: 'disk_usage', payload: {}, wait: true })
    expect(res[0]).toMatchObject({ clientId: 'c-1', ok: true, result: { status: 'success', exitCode: 0 } })
  })

  it('omits wait for fire-mode (reboot)', async () => {
    mockFetch.mockResolvedValue(ok({ actionId: 'a1', status: 'sent' }))
    const { result } = renderHook(() => useDispatchAction())
    await act(async () => {
      await result.current.dispatch({ clientIds: ['c-1'], type: 'reboot', payload: {}, wait: false })
    })
    const body = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body.wait).toBeUndefined()
  })

  it('surfaces a 429 rate-limit as a friendly error result', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 429, json: async () => ({ error: 'rate limit: 1 reboot per 60min' }) })
    const { result } = renderHook(() => useDispatchAction())
    let res: any
    await act(async () => {
      res = await result.current.dispatch({ clientIds: ['c-1'], type: 'reboot', payload: {}, wait: false })
    })
    expect(res[0].ok).toBe(false)
    expect(res[0].error).toMatch(/rate limit/i)
  })

  it('attaches operator provenance + actionId when a key is enrolled', async () => {
    mockProv.mockResolvedValue({
      actionId: 'sig-action-1',
      provenance: { signer: 'operator', keyId: 'op1', issuedAt: 123, sig: 'SIGB64' },
    })
    mockFetch.mockResolvedValue(ok({ status: 'success', exitCode: 0 }))
    const { result } = renderHook(() => useDispatchAction())
    await act(async () => {
      await result.current.dispatch({ clientIds: ['c-1'], type: 'disk_usage', payload: { a: 1 }, wait: true })
    })
    expect(mockProv).toHaveBeenCalledWith('c-1', 'disk_usage', { a: 1 })
    const body = JSON.parse(mockFetch.mock.calls[0][1].body)
    expect(body.actionId).toBe('sig-action-1')
    expect(body.provenance).toEqual({ signer: 'operator', keyId: 'op1', issuedAt: 123, sig: 'SIGB64' })
  })

  it('dispatches to each clientId for a multi-id call (future bulk)', async () => {
    mockFetch.mockResolvedValue(ok({ status: 'success', exitCode: 0, stdout: '', stderr: '' }))
    const { result } = renderHook(() => useDispatchAction())
    await act(async () => {
      await result.current.dispatch({ clientIds: ['c-1', 'c-2'], type: 'flush_dns', payload: {}, wait: true })
    })
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })
})
