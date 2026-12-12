import { useState } from 'react'
import { MessageSquare } from 'lucide-react'
import { useBotConversations, type ConversationDetail } from '../hooks/useBotConversations'
import { DataPanel } from '../primitives/DataPanel'
import { EmptyState } from '../primitives/EmptyState'
import { Button } from '../ui/button'
import { timeAgo } from '../utils/timeAgo'

function anonymizePhone(phone: string): string {
  if (phone.length < 5) return phone
  return phone.slice(0, 4) + ' ••• ' + phone.slice(-4)
}

export function BotConversationsList() {
  const { conversations, fetchHistory } = useBotConversations()
  const [expandedPhone, setExpandedPhone] = useState<string | null>(null)
  const [detail, setDetail] = useState<ConversationDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<Error | null>(null)

  const onView = async (phone: string) => {
    if (expandedPhone === phone) {
      setExpandedPhone(null)
      setDetail(null)
      setDetailError(null)
      return
    }
    setExpandedPhone(phone)
    setDetail(null)
    setDetailError(null)
    setDetailLoading(true)
    try {
      const d = await fetchHistory(phone)
      setDetail(d)
    } catch (e) {
      setDetailError(e instanceof Error ? e : new Error(String(e)))
    } finally {
      setDetailLoading(false)
    }
  }

  if (conversations.length === 0) {
    return (
      <DataPanel title="Active conversations">
        <EmptyState icon={<MessageSquare size={28} strokeWidth={1.5} />} title="No active conversations." />
      </DataPanel>
    )
  }

  return (
    <DataPanel title={`Active conversations · ${conversations.length}`}>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-[10px] uppercase tracking-wider text-slate-500">
            <th className="text-left px-4 py-2">Phone</th>
            <th className="text-left px-4 py-2">Identity</th>
            <th className="text-left px-4 py-2 w-16">Msgs</th>
            <th className="text-left px-4 py-2 w-32">Last activity</th>
            <th className="text-right px-4 py-2 w-24">Action</th>
          </tr>
        </thead>
        <tbody>
          {conversations.map(c => (
            <tr key={c.phoneNumber} className="border-t border-white/5 align-top">
              <td className="px-4 py-2 font-mono text-slate-300">{anonymizePhone(c.phoneNumber)}</td>
              <td className="px-4 py-2 text-slate-300">
                {c.identity ? `${c.identity.fullName} · ${c.identity.tenantName}` : <span className="text-slate-500">Unknown</span>}
              </td>
              <td className="px-4 py-2 text-slate-400">{c.messageCount}</td>
              <td className="px-4 py-2 text-slate-500">{timeAgo(c.lastActivityAt)}</td>
              <td className="px-4 py-2 text-right">
                <Button size="sm" variant="ghost" onClick={() => onView(c.phoneNumber)}>
                  {expandedPhone === c.phoneNumber ? 'Hide' : 'View'}
                </Button>
                {expandedPhone === c.phoneNumber ? (
                  <div className="mt-2 rounded bg-black/40 px-3 py-2 text-left text-[11px] text-slate-400 font-mono whitespace-pre-wrap">
                    {detailLoading && 'Loading…'}
                    {detailError && `Error: ${detailError.message}`}
                    {detail && (
                      <div className="space-y-1">
                        {detail.messages.map((m, i) => (
                          <div key={i}>
                            <span className={m.role === 'assistant' ? 'text-blue-300' : 'text-green-300'}>{m.role}</span>{': '}
                            {m.content}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </DataPanel>
  )
}
