import { BotHealthCard } from '../panels/BotHealthCard'
import { BotVolumeCard } from '../panels/BotVolumeCard'
import { BotConversationsList } from '../panels/BotConversationsList'
import { BotSendTestPanel } from '../panels/BotSendTestPanel'

export function BotView() {
  return (
    <div className="max-w-7xl mx-auto space-y-4">
      <h1 className="text-[10px] uppercase tracking-[1.5px] text-slate-500">Bot</h1>
      <BotHealthCard />
      <BotVolumeCard />
      <BotConversationsList />
      <BotSendTestPanel />
    </div>
  )
}
