import type { ChatTemplate, KnowledgeInput, FieldObservations } from './knowledge.ts'

import { services } from './ticket.ts'

export const messageRecipients = [
  'agent',
  'dispatcher',
  'applicant',
  'thread',
  'system',
  ...services,
] as const
export type MessageRecipient = (typeof messageRecipients)[number]

export type Source = 'agent' | 'fixture' | 'system'
export type Message = {
  role: 'user' | 'assistant'
  text: string
  recipient?: MessageRecipient | null
  messageId?: string
  source?: Source
  model?: string
}
export type ChatMessage = Message & { at: string | null }

type Pending = {
  messageId: string
  text: string
  busy: boolean
  attempts: number
  nextAttemptAt: string | null
  error: string | null
}
export type Chat = {
  author?: string
  agentPaused: boolean
  number: string
  clinic: string
  id: string
  title: string
  closed: boolean
  ticketId: string | null
  draft: string | null
  draftVersion: string | null
  pending: Pending | null
  messages: ChatMessage[]
  template: ChatTemplate | null
}

export type ChatReply = FieldObservations & {
  title: string
  reply: string
  draft: string | null
  model?: string
  template?: ChatTemplate | null
  proposal?: KnowledgeInput | null
}
