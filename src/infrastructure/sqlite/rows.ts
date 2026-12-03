import { z } from 'zod'
import { messageRecipients } from '../../domain/conversation.ts'
import { phases, responders, routes, services, statuses } from '../../domain/ticket.ts'
import { storedTemplateSchema } from '../../domain/template-schema.ts'
import type { HistoryItem, Ticket } from '../../domain/ticket-card.ts'

const maybeText = z.string().nullable()
const recipient = z.enum(messageRecipients).nullable()
const sqliteFlag = z.union([z.literal(0), z.literal(1)]).transform((value) => value === 1)

/** Shared by the employee card and the smaller integration receipt. */
export const receiptRow = z.object({
  number: z.string(),
  eventId: z.string(),
  clinic: z.string(),
  createdAt: z.string(),
  status: z.enum(statuses),
  phase: z.enum(phases),
  route: z.enum(services).nullable(),
  suggestion: z.enum(routes).nullable(),
  reply: maybeText,
  currentQuestion: maybeText,
  suggestionSource: maybeText,
  decisionVersion: z.int().nonnegative(),
  decidedBy: maybeText,
})

const ticketRow = receiptRow.extend({
  id: z.string(),
  title: z.string(),
  author: z.string(),
  originalText: z.string(),
  text: z.string(),
  manual: sqliteFlag,
  requestedService: z.enum(services).nullable(),
  dispatcherClaimed: sqliteFlag,
  suggestedResponder: z.enum(responders).nullable(),
  template: storedTemplateSchema,
  questionRevision: z.int().nullable(),
  nextAttemptAt: maybeText,
  attempts: z.int().nonnegative(),
  lastError: maybeText,
  updatedAt: z.string(),
})

export function readTicket(row: unknown, agentPaused: boolean): Ticket {
  const { questionRevision, template, ...ticket } = ticketRow.parse(row)
  const dispatcherQuestion =
    ticket.status === 'requested_info' &&
    ticket.decidedBy !== 'auto' &&
    (questionRevision !== null || ticket.decidedBy !== null)
  // A dispatcher assignment belongs to one history event, not to the ticket as a whole.
  const visible = dispatcherQuestion
    ? template?.version !== undefined && template.assignedQuestion === questionRevision
    : template?.assignedQuestion === undefined
  return { ...ticket, questionRevision, template: visible ? template : null, agentPaused }
}

export const historyRow = z.object({
  at: z.string(),
  status: z.enum([...phases, ...statuses]),
  note: z.string(),
  recipient,
  senderId: maybeText,
  speaker: z.enum(['applicant', 'dispatcher', 'agent', 'service']).nullable(),
  text: maybeText,
  attempt: z.int().nullable(),
  nextAttemptAt: maybeText,
}) satisfies z.ZodType<HistoryItem>

export const messageRow = z.object({
  role: z.enum(['user', 'assistant']),
  event_key: maybeText,
  recipient,
  text: z.string(),
  at: maybeText,
  source: z.enum(['system', 'fixture', 'agent']).nullable(),
  model: maybeText,
})
