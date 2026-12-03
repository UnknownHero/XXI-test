import type { RequestEvent } from './request-contract.ts'
import type { DispatchDecision, TicketAnalysis } from './dispatch.ts'
import type { ChatTemplate } from './knowledge.ts'

/** An external event, a public receipt and an internal ticket need not share an ID. */
export type RegistrationRef = { id: string; number: string }
export type DraftSlot = { chatId: string; sequence: number }

/** The use case owns the transaction: persistence must not commit before its history is written. */
export interface RegistrationRepository {
  reserveEventKey(): string
  findEvent(clinic: string, eventId: string): (RegistrationRef & { originalText: string }) | null
  findOwnedDraft(
    chatId: string,
    owner: string,
    clinic: string,
  ): (DraftSlot & { ticket: RegistrationRef | null }) | null
  add(event: RequestEvent, author: string, slot?: DraftSlot): RegistrationRef
  deferAnalysis(id: string, dueAt: number, reason: string): void
}

export interface DispatchRepository {
  readContext(id: string): {
    originalText: string
    template: ChatTemplate | null
    dispatcherInstruction?: string
    question: string | null
    answer: string | null
  }
  saveRecommendation(id: string, recommendation: Pick<TicketAnalysis, 'result' | 'state'>): void
  /** Compare-and-set, audit record and (for delivery only) immutable task snapshot. */
  recordDecision(
    id: string,
    decision: DispatchDecision,
    decidedBy: string,
    expectedVersion?: number,
  ): { author: string; clinic: string }
  delegate(
    id: string,
    text: string,
    eventId: string,
    expectedVersion: number,
    senderId: string,
  ): boolean
  clarify(id: string, text: string, toAgent?: boolean): void
  advanceService(id: string, next: 'in_progress' | 'done'): void
}
