import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export function inspectLedger(path: string, identifier?: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const identifiers = `printf('E%02d',i.seq) AS number,
  CASE WHEN i.chat_id IS NULL THEN t.eventId END AS externalEvent`
    if (identifier) {
      // A clinic-scoped external event may coincidentally have the same spelling as a public number.
      const entry = /^E[0-9]+$/i.test(identifier)
        ? db
            .prepare(
              "SELECT ticket_id FROM inbox_entries WHERE seq=? AND printf('E%02d',seq)=upper(?)",
            )
            .get(identifier.slice(1), identifier)
        : undefined
      console.table(
        db
          .prepare(
            `SELECT ${identifiers}, t.clinic, h.at, h.status AS event, h.attempt, h.nextAttemptAt, h.note
         FROM tickets AS t JOIN inbox_entries AS i ON i.ticket_id=t.id
         JOIN ticket_history AS h ON h.ticketId=t.id
         WHERE ${entry ? 't.id=?' : '(t.id=? OR t.eventId=?)'} ORDER BY t.clinic, h.sequence`,
          )
          .all(...(entry ? [entry.ticket_id] : [identifier, identifier])),
      )
    } else {
      console.table(
        db
          .prepare(
            `SELECT ${identifiers}, t.clinic, t.status, t.suggestion, t.route, t.attempts, t.lastError
         FROM tickets AS t JOIN inbox_entries AS i ON i.ticket_id=t.id
         ORDER BY i.seq DESC LIMIT 25`,
          )
          .all(),
      )
      console.table(db.prepare(readFileSync('report.sql', 'utf8')).all())
    }
  } finally {
    db.close()
  }
}
