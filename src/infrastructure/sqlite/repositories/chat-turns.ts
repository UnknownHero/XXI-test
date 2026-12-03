import type { ChatTemplate } from '../../../domain/knowledge.ts'
import { getDb, writeConnection } from '../connection.ts'

/** A turn is durable before Pi is called; only its current token may complete or reschedule it. */
export const chatTurns = {
  priorText(id: string, event: string) {
    const row = getDb()
      .prepare('SELECT text FROM chat_messages WHERE chat_id=? AND event_key=?')
      .get(id, event)
    return row ? String(row.text) : null
  },
  rename(id: string, title: string) {
    writeConnection().prepare('UPDATE chats SET title=? WHERE id=?').run(title, id)
  },
  draft(id: string) {
    const draft = getDb().prepare('SELECT draft FROM chats WHERE id=?').get(id)?.draft
    return typeof draft === 'string' ? draft : null
  },
  reserve(
    id: string,
    event: string,
    lease: { token: string; until: number; retryAt: number; error: string | null },
  ) {
    writeConnection()
      .prepare(
        `INSERT INTO chat_pending(chat_id,event_key,token,lease_until,retry_at,error) VALUES(?,?,?,?,?,?)
      ON CONFLICT(chat_id) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until,retry_at=excluded.retry_at,error=excluded.error`,
      )
      .run(id, event, lease.token, lease.until, lease.retryAt, lease.error)
  },
  retry(id: string, token: string, reason: string) {
    getDb()
      .prepare(
        `UPDATE chat_pending SET lease_until=0,retries=retries+1,retry_at=?+min(300000,5000*(1<<min(retries,6))),error=?
      WHERE chat_id=? AND token=?`,
      )
      .run(Date.now(), reason, id, token)
  },
  finish(id: string, token: string, template?: ChatTemplate | null) {
    const db = writeConnection()
    if (!db.prepare('DELETE FROM chat_pending WHERE chat_id=? AND token=?').run(id, token).changes)
      return false
    db.prepare(
      `INSERT INTO chat_knowledge(chat_id,template) VALUES(?,?) ON CONFLICT(chat_id) DO UPDATE SET template=excluded.template`,
    ).run(id, template ? JSON.stringify(template) : null)
    return true
  },
  saveDraft(id: string, title: string, text: string | null) {
    writeConnection().prepare('UPDATE chats SET title=?,draft=? WHERE id=?').run(title, text, id)
  },
  nextDue(now: number) {
    const row = getDb()
      .prepare(
        `SELECT c.id,c.owner,p.event_key,m.text FROM chat_pending p
      JOIN chats c ON c.id=p.chat_id JOIN chat_messages m ON m.chat_id=p.chat_id AND m.event_key=p.event_key
      WHERE c.ticket_id IS NULL AND p.lease_until<=? AND p.retry_at<=? ORDER BY p.retry_at,m.seq LIMIT 1`,
      )
      .get(now, now)
    return row
      ? {
          id: String(row.id),
          owner: String(row.owner),
          text: String(row.text),
          event: String(row.event_key),
        }
      : null
  },
  draftOwner(id: string) {
    const row = getDb()
      .prepare(
        `SELECT owner FROM chats WHERE id=? AND EXISTS (SELECT 1 FROM chat_messages WHERE chat_id=chats.id AND role='user')`,
      )
      .get(id)
    return row ? String(row.owner) : null
  },
}
