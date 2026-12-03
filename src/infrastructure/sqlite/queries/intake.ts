/** Used inside the registration transaction. All values are bound by the caller. */
export const intakeSql = {
  reserve: `UPDATE form_event_counter SET last_number = last_number + 1
    WHERE id = 1 RETURNING printf('E%02d', last_number) AS eventId`,
  eventTaken: 'SELECT 1 FROM tickets WHERE eventId = ? LIMIT 1',
  insert: `INSERT INTO tickets(id,eventId,clinic,author,originalText,text,status,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,'registered',?,?)`,
  number: 'INSERT INTO inbox_entries(seq, ticket_id) VALUES (?, ?)',
  linkNumber: 'UPDATE inbox_entries SET ticket_id = ? WHERE chat_id = ? AND ticket_id IS NULL',
  closeChat: 'UPDATE chats SET ticket_id = ?, draft = NULL WHERE id = ?',
  draft: `SELECT c.ticket_id, entry.seq FROM chats c JOIN inbox_entries entry ON entry.chat_id = c.id
    WHERE c.id = ? AND c.owner = ? AND c.clinic = ?`,
  replay: `SELECT t.id, t.originalText, entry.seq FROM tickets t JOIN inbox_entries entry ON entry.ticket_id = t.id
    WHERE t.clinic = ? AND t.eventId = ?`,
  defer: 'UPDATE tickets SET dueAt=?,lastError=? WHERE id=?',
} as const
