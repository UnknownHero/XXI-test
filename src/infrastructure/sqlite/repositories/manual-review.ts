import type { ChatTemplate } from '../../../domain/knowledge.ts'
import type { Service } from '../../../domain/ticket.ts'
import type { Account } from '../../../domain/access.ts'
import { getDb, writeConnection } from '../connection.ts'
import { append } from '../conversations.ts'

export const manualReview = {
  attachQuestionForm(id: string, template: ChatTemplate) {
    writeConnection()
      .prepare('UPDATE tickets SET manual=1,fieldState=? WHERE id=?')
      .run(JSON.stringify(template), id)
  },
  claimThread(id: string, note: string) {
    const db = writeConnection(),
      at = new Date().toISOString()
    db.prepare('UPDATE tickets SET dispatcherClaimed=1,updatedAt=? WHERE id=?').run(at, id)
    db.prepare(
      "INSERT INTO ticket_history(ticketId,at,status,note) VALUES(?,?,'dispatcher_claimed',?)",
    ).run(id, at, note)
  },
  takeOver(id: string, claim: boolean) {
    writeConnection()
      .prepare(
        `UPDATE tickets SET manual=1,status='review',route=NULL,currentQuestion=NULL,
      dispatcherClaimed=CASE WHEN ?=1 THEN 1 ELSE dispatcherClaimed END,
      leaseUntil=0,leaseToken=NULL,dueAt=0,lastError=NULL WHERE id=?`,
      )
      .run(claim ? 1 : 0, id)
  },
  visibleChat(id: string, actor: Account) {
    const row = getDb()
      .prepare(
        'SELECT ticket_id,owner,clinic FROM chats WHERE id=? AND (?=1 OR (owner=? AND clinic=?))',
      )
      .get(id, actor.role === 'dispatcher' ? 1 : 0, actor.id, actor.clinic)
    return row
      ? {
          ticketId: row.ticket_id === null ? null : String(row.ticket_id),
          owner: String(row.owner),
          clinic: String(row.clinic),
        }
      : null
  },
  userMessages(id: string) {
    return getDb()
      .prepare("SELECT text FROM chat_messages WHERE chat_id=? AND role='user' ORDER BY seq")
      .all(id)
      .map((row) => String(row.text))
  },
  requestService(id: string, service: Service) {
    writeConnection().prepare('UPDATE tickets SET requestedService=? WHERE id=?').run(service, id)
  },
  closeTurn(id: string, note: string) {
    writeConnection().prepare('DELETE FROM chat_pending WHERE chat_id=?').run(id)
    append(id, 'assistant', note, null, 'system', undefined, 'applicant')
  },
  priorReply(id: string, key: string) {
    const row = getDb()
      .prepare('SELECT text FROM ticket_history WHERE ticketId=? AND messageKey=?')
      .get(id, key)
    return row ? String(row.text) : null
  },
  addReply(id: string, key: string, senderId: string, note: string, text: string) {
    const db = writeConnection(),
      at = new Date().toISOString()
    db.prepare(
      `INSERT INTO ticket_history(ticketId,at,status,note,speaker,senderId,recipient,text,messageKey)
       VALUES(?,?,'dispatcher_replied',?,'dispatcher',?,'thread',?,?)`,
    ).run(id, at, note, senderId, text, key)
    db.prepare('UPDATE tickets SET updatedAt=? WHERE id=?').run(at, id)
  },
}
