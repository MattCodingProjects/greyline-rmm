import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import { screen, fireEvent } from '@testing-library/dom'

vi.mock('../../api', () => ({
  apiFetch: vi.fn(),
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

import { apiFetch } from '../../api'
import { toast } from 'sonner'
import { BotSendTestPanel } from './BotSendTestPanel'

function mockResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response
}

describe('BotSendTestPanel', () => {
  beforeEach(() => vi.clearAllMocks())

  it('Send is disabled when phone is invalid', () => {
    render(<BotSendTestPanel />)
    fireEvent.change(screen.getByPlaceholderText(/\+27/i), { target: { value: '12345' } })
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hi' } })
    const btn = screen.getByRole('button', { name: /^send$/i }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })

  it('Send is disabled when text is empty', () => {
    render(<BotSendTestPanel />)
    fireEvent.change(screen.getByPlaceholderText(/\+27/i), { target: { value: '+27821234567' } })
    const btn = screen.getByRole('button', { name: /^send$/i }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })

  it('Send opens confirm step on valid input', () => {
    render(<BotSendTestPanel />)
    fireEvent.change(screen.getByPlaceholderText(/\+27/i), { target: { value: '+27821234567' } })
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }))
    expect(screen.getByText(/real WhatsApp message/i)).toBeInTheDocument()
  })

  it('Confirm dispatches POST', async () => {
    ;(apiFetch as any).mockResolvedValueOnce(mockResponse({ ok: true }))
    render(<BotSendTestPanel />)
    fireEvent.change(screen.getByPlaceholderText(/\+27/i), { target: { value: '+27821234567' } })
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }))
    fireEvent.click(screen.getByRole('button', { name: /^confirm$/i }))
    await waitFor(() => expect(apiFetch).toHaveBeenCalled())
    const [url, opts] = (apiFetch as any).mock.calls[0]
    expect(url).toBe('/api/bot/send-test')
    expect(opts.method).toBe('POST')
    expect(JSON.parse(opts.body)).toEqual({ to: '+27821234567', text: 'hello' })
    expect(toast.success).toHaveBeenCalled()
  })

  it('Cancel returns to form preserving input', () => {
    render(<BotSendTestPanel />)
    fireEvent.change(screen.getByPlaceholderText(/\+27/i), { target: { value: '+27821234567' } })
    fireEvent.change(screen.getByPlaceholderText(/message/i), { target: { value: 'hello' } })
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }))
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }))
    expect((screen.getByPlaceholderText(/message/i) as HTMLInputElement).value).toBe('hello')
  })
})
