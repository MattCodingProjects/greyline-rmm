import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))

import { apiFetch } from '../../api'
import { useDeviceProcesses, parseListProcesses } from './useDeviceProcesses'

function mockResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

const MACOS_SAMPLE = `  PID COMM
  324 logd
 5969 GreylineAgent
 8245 Chrome Helper`

const WINDOWS_SAMPLE = `"GreylineAgent.exe","5969","Services","0","45,234 K"
"chrome.exe","8245","Console","1","312,128 K"`

describe('parseListProcesses', () => {
  it('parses macOS/Linux ps axo pid,comm output', () => {
    const rows = parseListProcesses(MACOS_SAMPLE)
    expect(rows).toEqual([
      { pid: 8245, name: 'Chrome Helper' },
      { pid: 5969, name: 'GreylineAgent' },
      { pid: 324,  name: 'logd' },
    ])
  })

  it('parses Windows tasklist CSV output', () => {
    const rows = parseListProcesses(WINDOWS_SAMPLE)
    expect(rows).toEqual([
      { pid: 8245, name: 'chrome.exe' },
      { pid: 5969, name: 'GreylineAgent.exe' },
    ])
  })

  it('skips header row in whitespace format', () => {
    const rows = parseListProcesses(MACOS_SAMPLE)
    expect(rows.find(r => r.name === 'COMM')).toBeUndefined()
  })

  it('handles empty / malformed input', () => {
    expect(parseListProcesses('')).toEqual([])
    expect(parseListProcesses('garbage with no pid')).toEqual([])
  })
})

describe('useDeviceProcesses', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('starts with processes=null, loading=false', () => {
    const { result } = renderHook(() => useDeviceProcesses('c-matt'))
    expect(result.current.processes).toBeNull()
    expect(result.current.loading).toBe(false)
  })

  it('refetch dispatches list_processes and stores parsed rows', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({
      status: 'success', stdout: MACOS_SAMPLE, stderr: '', exitCode: 0,
    }))
    const { result } = renderHook(() => useDeviceProcesses('c-matt'))
    await act(async () => { await result.current.refetch() })

    const [url, opts] = (apiFetch as any).mock.calls[0]
    expect(url).toBe('/api/actions/')
    expect(opts.method).toBe('POST')
    expect(JSON.parse(opts.body)).toMatchObject({
      clientId: 'c-matt', type: 'list_processes', wait: true,
    })
    expect(result.current.processes).toHaveLength(3)
  })

  it('captures error when dispatch fails', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({ error: 'boom' }, 500))
    const { result } = renderHook(() => useDeviceProcesses('c-matt'))
    await act(async () => { await result.current.refetch() })
    expect(result.current.error).toBeTruthy()
    expect(result.current.processes).toBeNull()
  })

  it('kill dispatches kill_process with name payload and auto-refetches', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({
      status: 'success', stdout: MACOS_SAMPLE, stderr: '', exitCode: 0,
    }))
    const { result } = renderHook(() => useDeviceProcesses('c-matt'))
    await act(async () => { await result.current.refetch() })

    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({
      status: 'success', stdout: '', stderr: '', exitCode: 0,
    }))
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({
      status: 'success', stdout: MACOS_SAMPLE, stderr: '', exitCode: 0,
    }))
    await act(async () => { await result.current.kill(5969, 'GreylineAgent') })

    const killCall = (apiFetch as any).mock.calls[1]
    expect(killCall[0]).toBe('/api/actions/')
    expect(JSON.parse(killCall[1].body)).toMatchObject({
      clientId: 'c-matt', type: 'kill_process', payload: { pid: 5969, name: 'GreylineAgent' }, wait: true,
    })
    expect(apiFetch).toHaveBeenCalledTimes(3)
  })
})
