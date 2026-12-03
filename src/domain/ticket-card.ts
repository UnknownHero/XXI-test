import type { MessageRecipient } from './conversation.ts'
import type { ChatTemplate } from './knowledge.ts'
import type { Phase, Responder, Route, Service, Status } from './ticket.ts'

export interface Ticket {
  id: string
  eventId: string
  number: string
  title: string
  clinic: string
  author: string
  text: string
  status: Status
  decisionVersion: number
  decidedBy: string | null
  phase: Phase
  manual: boolean
  originalText: string
  template: ChatTemplate | null
  suggestedResponder: Responder | null
  dispatcherClaimed: boolean
  agentPaused: boolean
  currentQuestion: string | null
  /** History event for this open question (not its possibly repeated wording). */
  questionRevision: number | null
  nextAttemptAt: string | null
  suggestionSource: string | null
  suggestion: Route | null
  reply: string | null
  requestedService: Service | null
  route: Service | null
  attempts: number
  lastError: string | null
  createdAt: string
  updatedAt: string
}
export type { RequestEvent } from './request-contract.ts'

/** A public number addresses the receipt. It is not the external event key. */
export type RequestReceipt = Pick<
  Ticket,
  | 'number'
  | 'eventId'
  | 'clinic'
  | 'status'
  | 'phase'
  | 'route'
  | 'suggestion'
  | 'suggestionSource'
  | 'reply'
  | 'currentQuestion'
  | 'decisionVersion'
  | 'decidedBy'
> & { registeredAt: string; deliveryStatus: 'pending' | 'delivered'; acknowledgedAt: string | null }

export interface HistoryItem {
  at: string
  status: Phase | Status
  recipient?: MessageRecipient | null
  senderId?: string | null
  speaker: 'applicant' | 'dispatcher' | 'agent' | 'service' | null
  text: string | null
  attempt: number | null
  nextAttemptAt: string | null
  note: string
}
