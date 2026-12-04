import type { Service } from '../../../domain/ticket.ts'
import { getDb, writeConnection } from '../connection.ts'

type Address =
  { speaker: 'dispatcher'; recipient: 'thread' } | { speaker: 'applicant'; recipient: Service }

export const threadMessages = {
  prior(id: string, key: string) {
    return getDb()
      .prepare('SELECT text,recipient FROM ticket_history WHERE ticketId=? AND messageKey=?')
      .get(id, key)
  },
  // Discussion is visible to the participants; it does not advance the ticket phase.
  append(id: string, key: string, senderId: string, note: string, text: string, address: Address) {
    const db = writeConnection(),
      at = new Date().toISOString()
    const status = address.speaker === 'dispatcher' ? 'dispatcher_replied' : 'author_message'
    db.prepare(
      `INSERT INTO ticket_history(ticketId,at,status,note,speaker,senderId,recipient,text,messageKey)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(id, at, status, note, address.speaker, senderId, address.recipient, text, key)
    db.prepare('UPDATE tickets SET updatedAt=? WHERE id=?').run(at, id)
  },
}
