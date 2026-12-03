import { randomUUID } from 'node:crypto'
import { remember, transaction } from '../../engine/db.ts'
import type { DraftSlot, RegistrationRef } from '../../domain/repositories.ts'
import { EngineError, requireText } from '../../engine/errors.ts'
import { needRole } from '../access/accounts.ts'
import { ticketDetail } from '../../infrastructure/sqlite/tickets.ts'
import { registrations } from '../../infrastructure/sqlite/repositories/registration.ts'
import { awaitAnalysis } from './analysis.ts'
import { getRequestReceipt } from '../../infrastructure/sqlite/receipts.ts'
import type { RequestEvent, RequestReceipt } from '../../domain/ticket-card.ts'

export { getRequestReceipt, type RequestReceipt, type RequestEvent }

type IntakeSource = { kind: 'external' } | { kind: 'chat'; chatId: string; registeredBy: string }
type Registration = RegistrationRef & { duplicate: boolean }

export function reserveEventId(actorId: string): string {
  needRole(actorId, 'admin')
  return transaction(() => registrations.reserveEventKey())
}

type NewTicket = {
  event: RequestEvent
  authorId: string
  registrar: string
  slot?: DraftSlot
}

/** Caller holds the transaction until ticket, registry, history and checkpoint are durable. */
function persistTicket({ event, authorId, registrar, slot }: NewTicket): Registration {
  const { id, number } = registrations.add(event, authorId, slot)
  // A direct form is addressed to registration, not to the service assigned later.
  // A chat registration is a receipt for its transcript/draft, not another authored turn.
  remember(
    id,
    'registered',
    registrar + ' зарегистрировал(а) обращение.',
    null,
    null,
    slot
      ? undefined
      : { speaker: 'applicant', senderId: authorId, recipient: 'system', text: event.text },
  )
  awaitAnalysis(id, 'analysis_wait', 'Заявка ожидает свободного обработчика для разбора.')
  return { id, number, duplicate: false }
}

function registerInTransaction(
  actorId: string,
  input: RequestEvent,
  source: IntakeSource,
): Registration {
  const actor = needRole(actorId, 'admin')
  if (actor.clinic !== input.clinic)
    throw new EngineError(403, 'Можно создавать заявки только своего филиала.')
  const event = {
    clinic: actor.clinic,
    eventId: requireText(input.eventId, 'Ключ события', 200),
    text: requireText(input.text, 'Описание', 4000),
  }

  if (source.kind === 'chat') {
    // The draft already owns a receipt number. Its chat ID is the replay key.
    const registrar =
      source.registeredBy === actor.id
        ? actor.name
        : needRole(source.registeredBy, 'dispatcher').name
    const owned = registrations.findOwnedDraft(source.chatId, actor.id, event.clinic)
    if (!owned) throw new EngineError(404, 'Диалог недоступен.')
    if (owned.ticket) return { ...owned.ticket, duplicate: true }
    // An external integration may already have used chat:<id> for another request.
    const collision = registrations.findEvent(event.clinic, event.eventId)
    if (collision) event.eventId = 'dialog:' + randomUUID()
    return persistTicket({ event, authorId: actor.id, registrar, slot: owned })
  }

  const prior = registrations.findEvent(event.clinic, event.eventId)
  if (prior) {
    // A replay compares the immutable event, including after its author supplies more detail.
    if (prior.originalText !== event.text)
      throw new EngineError(409, 'Этот ключ события уже использован для другого текста.')
    return { id: prior.id, number: prior.number, duplicate: true }
  }
  return persistTicket({
    event,
    authorId: actor.id,
    registrar: actor.name,
  })
}

export function registerRequest(
  actorId: string,
  event: RequestEvent,
): { receipt: RequestReceipt; duplicate: boolean } {
  return transaction(() => {
    const accepted = registerInTransaction(actorId, event, { kind: 'external' })
    return { receipt: getRequestReceipt(actorId, accepted.number), duplicate: accepted.duplicate }
  })
}

function registerCard(actorId: string, event: RequestEvent, source: IntakeSource) {
  return transaction(() => {
    const accepted = registerInTransaction(actorId, event, source)
    return { ...ticketDetail(actorId, accepted.id), duplicate: accepted.duplicate }
  })
}

export function submitTicketForm(actorId: string, event: RequestEvent) {
  return registerCard(actorId, event, { kind: 'external' })
}

export function registerChatTicket(
  authorId: string,
  draft: { chatId: string; clinic: string; text: string; registeredBy?: string },
) {
  const event = { eventId: 'chat:' + draft.chatId, clinic: draft.clinic, text: draft.text }
  return registerCard(authorId, event, {
    kind: 'chat',
    chatId: draft.chatId,
    registeredBy: draft.registeredBy ?? authorId,
  })
}

/** Compatibility with callers of the original engine API. */
export function createTicket(
  actorId: string,
  eventId: string,
  clinic: string,
  text: string,
  chatId?: string,
  registeredBy = actorId,
) {
  return registerCard(
    actorId,
    { eventId, clinic, text },
    chatId ? { kind: 'chat', chatId, registeredBy } : { kind: 'external' },
  )
}
