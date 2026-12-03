import { EngineError } from '../../../engine/errors.ts'
import type { RegistrationRepository } from '../../../domain/repositories.ts'
import { displayNumber, nextInboxSequence } from '../ledger.ts'
import { getDb, writeConnection } from '../connection.ts'

export const registrations: RegistrationRepository = {
  reserveEventKey() {
    const db = writeConnection()
    const next = db.prepare(`UPDATE form_event_counter SET last_number=last_number+1 WHERE id=1
      RETURNING printf('E%02d',last_number) AS eventId`)
    const used = db.prepare('SELECT 1 FROM tickets WHERE eventId=? LIMIT 1')
    let key: string
    do {
      key = String(next.get()!.eventId)
    } while (used.get(key))
    return key
  },
  findEvent(clinic, eventId) {
    const row = getDb()
      .prepare(
        `SELECT t.id,t.originalText,i.seq FROM tickets t
      JOIN inbox_entries i ON i.ticket_id=t.id WHERE t.clinic=? AND t.eventId=?`,
      )
      .get(clinic, eventId)
    return row
      ? {
          id: String(row.id),
          number: displayNumber(Number(row.seq)),
          originalText: String(row.originalText),
        }
      : null
  },
  findOwnedDraft(chatId, owner, clinic) {
    const row = getDb()
      .prepare(
        `SELECT c.ticket_id,i.seq FROM chats c JOIN inbox_entries i ON i.chat_id=c.id
      WHERE c.id=? AND c.owner=? AND c.clinic=?`,
      )
      .get(chatId, owner, clinic)
    if (!row) return null
    const sequence = Number(row.seq)
    return {
      chatId,
      sequence,
      ticket:
        row.ticket_id === null
          ? null
          : { id: String(row.ticket_id), number: displayNumber(sequence) },
    }
  },
  add(event, author, slot) {
    const db = writeConnection()
    const seq = slot?.sequence ?? nextInboxSequence(db)
    const id = displayNumber(seq),
      at = new Date().toISOString()
    db.prepare(
      `INSERT INTO tickets(id,eventId,clinic,author,originalText,text,status,createdAt,updatedAt)
      VALUES(?,?,?,?,?,?,'registered',?,?)`,
    ).run(id, event.eventId, event.clinic, author, event.text, event.text, at, at)
    if (slot) {
      // A confirmed draft keeps the number already shown in the inbox.
      const linked = db
        .prepare(
          'UPDATE inbox_entries SET ticket_id=? WHERE seq=? AND chat_id=? AND ticket_id IS NULL',
        )
        .run(id, seq, slot.chatId)
      if (linked.changes !== 1)
        throw new EngineError(409, 'Не удалось связать заявку с номером диалога.')
      db.prepare('UPDATE chats SET ticket_id=?,draft=NULL WHERE id=?').run(id, slot.chatId)
    } else db.prepare('INSERT INTO inbox_entries(seq,ticket_id) VALUES(?,?)').run(seq, id)
    return { id, number: displayNumber(seq) }
  },
  deferAnalysis(id, dueAt, reason) {
    writeConnection()
      .prepare('UPDATE tickets SET dueAt=?,lastError=? WHERE id=?')
      .run(dueAt, reason, id)
  },
}
