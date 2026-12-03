import { getDb, readSnapshot } from './connection.ts'
import { EngineError } from '../../engine/errors.ts'
import type { ChatMessage } from '../../domain/conversation.ts'
import { settings } from '../../engine/telemetry.ts'
import { requireActor } from '../../features/access/accounts.ts'
import { ticketScope } from './scope.ts'
import type { Ticket, HistoryItem } from '../../domain/ticket-card.ts'
import { cardColumns, cardTables, oldQuestionMarker } from './queries/projection.ts'
import { historyRow, messageRow, readTicket } from './rows.ts'

export type { Status } from '../../domain/ticket.ts'
export type { Ticket, HistoryItem } from '../../domain/ticket-card.ts'

function historicalEvent(event: HistoryItem): HistoryItem {
  // Translate only signatures of actions explicitly recorded by the old writer.
  // Unknown notes retain their original code, text and timestamp.
  let status = event.status
  if (status === 'registered' && event.note.includes(' добавил(а) уточнение: '))
    status = 'author_replied'
  else if (status === 'registered' && event.note.endsWith('Повтор запланирован.'))
    status = 'analysis_retry'
  else if (status === 'review' && event.note.includes(' предложил маршрут «'))
    status = 'recommendation_ready'
  else if (status === 'requested_info' && event.note.includes(oldQuestionMarker))
    status = 'question_sent'
  else if (status === 'queued' && event.note.includes(' подтвердил(а) маршрут «'))
    status = 'route_confirmed'
  else if (status === 'queued' && event.note.endsWith('Повтор запланирован.'))
    status = 'delivery_retry'
  return { ...event, status }
}
export function listTickets(actorId: string): Ticket[] {
  const { where, args } = ticketScope(requireActor(actorId))
  const paused = !settings().agentEnabled
  return getDb()
    .prepare(
      `
    SELECT ${cardColumns} FROM ${cardTables}
    WHERE ${where} ORDER BY tickets.createdAt DESC, tickets.rowid DESC
  `,
    )
    .all(...args)
    .map((row) => readTicket(row, paused))
}
export type { ChatMessage } from '../../domain/conversation.ts'

export function ticketDetail(
  actorId: string,
  id: string,
): Ticket & { history: HistoryItem[]; chatId: string | null; chatMessages: ChatMessage[] } {
  const { where, args } = ticketScope(requireActor(actorId))
  return readSnapshot(() => {
    const db = getDb()
    const row = db
      .prepare(
        `
      SELECT ${cardColumns}, entry.chat_id AS chatId
      FROM ${cardTables} WHERE tickets.id = ? AND ${where}
    `,
      )
      .get(id, ...args)
    if (!row) throw new EngineError(404, 'Заявка недоступна в этом кабинете.')
    const ticket = readTicket(row, !settings().agentEnabled)
    const chatId = row.chatId === null ? null : String(row.chatId)
    const history = db
      .prepare(
        `
      SELECT at, status, note, attempt, nextAttemptAt, speaker, text, recipient, senderId
      FROM ticket_history WHERE ticketId = ? ORDER BY sequence
    `,
      )
      .all(id)
      .map((record) => historicalEvent(historyRow.parse(record)))
    return {
      ...ticket,
      history,
      chatId,
      chatMessages: chatId ? transcript(chatId, id, ticket.number) : [],
    }
  })
}

export function transcript(chatId: string, ticketId: string | null, number: string): ChatMessage[] {
  const rows = getDb()
    .prepare(
      `SELECT m.role,m.text,m.at,m.event_key,m.recipient,s.source,s.model FROM chat_messages m
    LEFT JOIN chat_message_sources s ON s.seq=m.seq WHERE m.chat_id=? ORDER BY m.seq`,
    )
    .all(chatId)
  return rows.map((record, index) => {
    const row = messageRow.parse(record)
    let text = row.text
    const at = row.at
    if (row.role === 'user')
      return {
        role: 'user',
        recipient: row.recipient,
        text,
        at,
        ...(row.event_key !== null ? { messageId: row.event_key } : {}),
      }
    const system = index === 0 || (ticketId !== null && index === rows.length - 1)
    const source = row.source ?? (system ? 'system' : 'fixture')
    if (ticketId && source === 'system' && index === rows.length - 1) {
      text = text.replace(
        'Заявка ' + ticketId + ' зарегистрирована.',
        'Заявка ' + number + ' зарегистрирована.',
      )
    }
    return {
      role: 'assistant',
      recipient: row.recipient,
      text,
      at,
      source,
      ...(row.model ? { model: row.model } : {}),
    }
  })
}
