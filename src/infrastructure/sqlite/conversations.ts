import { randomUUID } from 'node:crypto'
import { emptyChatTitle, subjectTitle } from '../../domain/chat-title.ts'
import { EngineError } from '../../engine/errors.ts'
import { requireActor } from '../../features/access/accounts.ts'
import { transcript } from './tickets.ts'
import { getDb, transaction, displayNumber, nextInboxSequence } from './ledger.ts'
import { readSnapshot } from './connection.ts'
import { settings } from '../../engine/telemetry.ts'
import type { ChatTemplate } from '../../domain/knowledge.ts'
import type { Source, Message, MessageRecipient, Chat } from '../../domain/conversation.ts'

export function administrator(actorId: string) {
  const actor = requireActor(actorId)
  if (actor?.role !== 'admin' || !actor.clinic) {
    throw new EngineError(403, 'Создавать и читать диалоги могут администраторы клиник')
  }
  return { id: actor.id, clinic: actor.clinic }
}

export function append(
  id: string,
  role: Message['role'],
  text: string,
  eventKey: string | null = null,
  source: Source = 'system',
  model?: string,
  recipient: MessageRecipient | null = null,
) {
  const db = getDb()
  const row = db
    .prepare(
      'INSERT INTO chat_messages(chat_id, role, text, event_key, recipient) VALUES (?, ?, ?, ?, ?)',
    )
    .run(id, role, text, eventKey, recipient)
  if (role === 'user') {
    const title = subjectTitle(text)
    if (title)
      db.prepare('UPDATE chats SET title=? WHERE id=? AND title=?').run(title, id, emptyChatTitle)
  }
  if (role === 'assistant') {
    db.prepare('INSERT INTO chat_message_sources(seq,source,model) VALUES (?,?,?)').run(
      row.lastInsertRowid,
      source,
      model ?? null,
    )
  }
}

export function readChat(actor: ReturnType<typeof administrator>, id: string): Chat {
  const db = getDb()
  const row = db
    .prepare(
      'SELECT c.*,i.seq AS inboxSeq,k.template FROM chats c JOIN inbox_entries i ON i.chat_id=c.id LEFT JOIN chat_knowledge k ON k.chat_id=c.id WHERE c.id=? AND c.owner=? AND c.clinic=?',
    )
    .get(id, actor.id, actor.clinic)
  if (!row) throw new EngineError(404, 'Диалог не найден')
  const ticketId = row.ticket_id === null ? null : String(row.ticket_id)
  const number = displayNumber(Number(row.inboxSeq))
  const messages = transcript(id, ticketId, number)
  const waiting = db
    .prepare(
      `SELECT p.event_key,p.lease_until,p.error,p.retry_at,p.retries,m.text FROM chat_pending p
    JOIN chat_messages m ON m.chat_id=p.chat_id AND m.event_key=p.event_key WHERE p.chat_id=?`,
    )
    .get(id)
  const pending = waiting
    ? {
        messageId: String(waiting.event_key),
        text: String(waiting.text),
        busy: Number(waiting.lease_until) > Date.now(),
        attempts: Number(waiting.retries),
        nextAttemptAt:
          Number(waiting.retry_at) > 0 ? new Date(Number(waiting.retry_at)).toISOString() : null,
        error: waiting.error === null ? null : String(waiting.error),
      }
    : null
  const draft = pending || row.draft === null ? null : String(row.draft)
  const revision = draft
    ? db
        .prepare(
          "SELECT event_key FROM chat_messages WHERE chat_id=? AND role='user' ORDER BY seq DESC LIMIT 1",
        )
        .get(id)?.event_key
    : null
  return {
    id: String(row.id),
    author: String(row.owner),
    agentPaused: !settings().agentEnabled,
    number,
    clinic: String(row.clinic),
    title: String(row.title),
    closed: ticketId !== null,
    ticketId,
    template: row.template ? (JSON.parse(String(row.template)) as ChatTemplate) : null,
    draft,
    draftVersion: draft && revision ? String(revision) : null,
    pending,
    messages,
  }
}

export function listChats(actorId: string): Chat[] {
  const actor = administrator(actorId)
  const db = getDb()
  return readSnapshot(() =>
    db
      .prepare('SELECT id FROM chats WHERE owner = ? AND clinic = ? ORDER BY rowid DESC')
      .all(actor.id, actor.clinic)
      .map((row) => readChat(actor, String(row.id))),
  )
}

export function getChat(actorId: string, id: string): Chat {
  const actor = administrator(actorId)
  return readSnapshot(() => readChat(actor, id))
}

export function newChat(actorId: string): Chat {
  const actor = administrator(actorId)
  const db = getDb()
  return transaction(() => {
    const id = randomUUID()
    db.prepare('INSERT INTO chats(id, owner, clinic, title) VALUES (?, ?, ?, ?)').run(
      id,
      actor.id,
      actor.clinic,
      emptyChatTitle,
    )
    db.prepare('INSERT INTO inbox_entries(seq,chat_id) VALUES (?,?)').run(nextInboxSequence(db), id)
    append(
      id,
      'assistant',
      'Помогу оформить заявку. Что случилось и где именно? Опишите своими словами, без данных пациентов.',
      null,
      'system',
      undefined,
      'applicant',
    )
    return readChat(actor, id)
  })
}
