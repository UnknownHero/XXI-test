import { randomUUID } from 'node:crypto'
import { displayNumber, getDb, nextInboxSequence, remember, transaction } from '../../engine/db.ts'
import { EngineError, requireText } from '../../engine/errors.ts'
import { needRole } from '../access/accounts.ts'
import { ticketDetail } from '../../infrastructure/sqlite/tickets.ts'
import { intakeSql as sql } from '../../infrastructure/sqlite/queries/intake.ts'
import { awaitAnalysis } from './analysis.ts'
import { getRequestReceipt } from '../../infrastructure/sqlite/receipts.ts'
import type { RequestEvent, RequestReceipt } from '../../domain/ticket-card.ts'

export { getRequestReceipt, type RequestReceipt, type RequestEvent }

type IntakeSource = { kind: 'external' } | { kind: 'chat'; chatId: string; registeredBy: string }
type Registration = { id: string; number: string; duplicate: boolean }

export function reserveEventId(actorId: string): string {
  needRole(actorId, 'admin')
  return transaction(() => {
    const db = getDb()
    const advance = db.prepare(sql.reserve)
    const used = db.prepare(sql.eventTaken)
    let key: string
    do {
      key = String(advance.get()!.eventId)
    } while (used.get(key))
    return key
  })
}

type NewTicket = {
  event: RequestEvent
  seq: number
  authorId: string
  registrar: string
  chatId?: string
}

/** Caller holds the transaction until ticket, registry, history and checkpoint are durable. */
function persistTicket({ event, seq, authorId, registrar, chatId }: NewTicket): Registration {
  const db = getDb()
  const id = displayNumber(seq)
  const at = new Date().toISOString()
  db.prepare(sql.insert).run(
    id,
    event.eventId,
    event.clinic,
    authorId,
    event.text,
    event.text,
    at,
    at,
  )

  if (chatId === undefined) {
    db.prepare(sql.number).run(seq, id)
  } else {
    const linked = db.prepare(sql.linkNumber).run(id, chatId)
    if (linked.changes !== 1)
      throw new EngineError(409, 'Не удалось связать заявку с номером диалога.')
    db.prepare(sql.closeChat).run(id, chatId)
  }
  remember(id, 'registered', registrar + ' зарегистрировал(а) обращение.')
  awaitAnalysis(id, 'analysis_wait', 'Заявка ожидает свободного обработчика для разбора.')
  return { id, number: id, duplicate: false }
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
  const db = getDb()

  if (source.kind === 'chat') {
    // The draft already owns a receipt number. Its chat ID is the replay key.
    const registrar =
      source.registeredBy === actor.id
        ? actor.name
        : needRole(source.registeredBy, 'dispatcher').name
    const owned = db.prepare(sql.draft).get(source.chatId, actor.id, event.clinic)
    if (!owned) throw new EngineError(404, 'Диалог недоступен.')
    const seq = Number(owned.seq)
    if (owned.ticket_id)
      return { id: String(owned.ticket_id), number: displayNumber(seq), duplicate: true }
    // An external integration may already have used chat:<id> for another request.
    const collision = db.prepare(sql.replay).get(event.clinic, event.eventId)
    if (collision) event.eventId = 'dialog:' + randomUUID()
    return persistTicket({ event, seq, authorId: actor.id, registrar, chatId: source.chatId })
  }

  const prior = db.prepare(sql.replay).get(event.clinic, event.eventId)
  if (prior) {
    // A replay compares the immutable event, including after its author supplies more detail.
    if (prior.originalText !== event.text)
      throw new EngineError(409, 'Этот ключ события уже использован для другого текста.')
    return { id: String(prior.id), number: displayNumber(Number(prior.seq)), duplicate: true }
  }
  return persistTicket({
    event,
    seq: nextInboxSequence(db),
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
