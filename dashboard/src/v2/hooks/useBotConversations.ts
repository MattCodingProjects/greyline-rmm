import { useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../../api'

export type ConversationSummary = {
  phoneNumber: string
  messageCount: number
  lastActivityAt: number
  identity: { fullName: string; tenantName: string } | null
}

export type ConversationMessage = {
  role: 'user' | 'assistant' | string
  content: string
  timestamp?: number
}

export type ConversationDetail = {
  phoneNumber: string
  messages: ConversationMessage[]
}

export function useBotConversations(): {
  conversations: ConversationSummary[]
  loading: boolean
  error: Error | null
  refetch: () => Promise<void>
  fetchHistory: (phoneNumber: string) => Promise<ConversationDetail>
} {
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)

  const refetch = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiFetch('/api/bot/conversations')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setConversations(Array.isArray(data) ? data : [])
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { refetch() }, [refetch])

  const fetchHistory = useCallback(async (phoneNumber: string): Promise<ConversationDetail> => {
    const res = await apiFetch(`/api/bot/conversations/${encodeURIComponent(phoneNumber)}`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  }, [])

  return { conversations, loading, error, refetch, fetchHistory }
}
