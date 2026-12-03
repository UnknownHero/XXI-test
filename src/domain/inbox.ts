import type { Phase, Status } from './ticket.ts'
export interface InboxItem {
  kind: 'chat' | 'ticket'
  id: string
  number: string
  title: string
  clinic: string
  status: Status | 'draft' | 'chat_pending' | 'chat_error'
  agentPaused?: boolean
  lastError?: string | null
  phase?: Phase
}
