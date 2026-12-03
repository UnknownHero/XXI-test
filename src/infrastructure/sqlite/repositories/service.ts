import type { ChatTemplate } from '../../../domain/knowledge.ts'
import { getDb, writeConnection } from '../connection.ts'

export const serviceReplies = {
  signature(id: string, actor: string, key: string) {
    const row = getDb()
      .prepare(
        'SELECT signature FROM service_reply_receipts WHERE ticketId=? AND actor=? AND event=?',
      )
      .get(id, actor, key)
    return row ? String(row.signature) : null
  },
  addMessage(id: string, senderId: string, sender: string, body: string) {
    const db = writeConnection(),
      at = new Date().toISOString()
    db.prepare(
      `INSERT INTO ticket_history(ticketId,at,status,note,speaker,senderId,recipient,text)
       VALUES(?,?,'service_message',?,'service',?,'thread',?)`,
    ).run(id, at, sender, senderId, body)
    db.prepare('UPDATE tickets SET updatedAt=? WHERE id=?').run(at, id)
  },
  record(id: string, actor: string, key: string, signature: string) {
    writeConnection()
      .prepare('INSERT INTO service_reply_receipts(ticketId,actor,event,signature) VALUES(?,?,?,?)')
      .run(id, actor, key, signature)
  },
}

/** These answers supplement the employee card, never the payload already sent to a service. */
export const supplements = {
  ticket(id: string) {
    const row = getDb()
      .prepare('SELECT author,text,status,currentQuestion FROM tickets WHERE id=?')
      .get(id)
    return row
      ? {
          author: String(row.author),
          text: String(row.text),
          status: String(row.status),
          currentQuestion: typeof row.currentQuestion === 'string' ? row.currentQuestion : null,
        }
      : null
  },
  previous(id: string, event: string) {
    const row = getDb()
      .prepare(
        'SELECT revision,content FROM delivered_supplement_receipts WHERE ticket_id=? AND event_key=?',
      )
      .get(id, event)
    return row ? { revision: Number(row.revision), content: String(row.content) } : null
  },
  open(id: string, question: string, template: ChatTemplate, at: string) {
    const db = writeConnection()
    db.prepare("INSERT INTO delivered_supplement_receipts VALUES(?,'open',0,'')").run(id)
    db.prepare('UPDATE tickets SET currentQuestion=?,fieldState=?,updatedAt=? WHERE id=?').run(
      question,
      JSON.stringify(template),
      at,
      id,
    )
  },
  saveAnswer(
    id: string,
    answer: { event: string; revision: number; text: string },
    next: { question: string | null; template: ChatTemplate; text: string },
    at: string,
  ) {
    const db = writeConnection()
    db.prepare('INSERT INTO delivered_supplement_receipts VALUES(?,?,?,?)').run(
      id,
      answer.event,
      answer.revision,
      answer.text,
    )
    db.prepare(
      'UPDATE tickets SET currentQuestion=?,fieldState=?,text=?,updatedAt=? WHERE id=?',
    ).run(next.question, JSON.stringify(next.template), next.text, at, id)
  },
  message(
    id: string,
    at: string,
    status: 'author_replied' | 'question_sent',
    note: string,
    speaker: 'applicant' | 'agent',
    senderId: string,
    recipient: 'thread' | 'applicant',
    text: string,
  ) {
    writeConnection()
      .prepare(
        'INSERT INTO ticket_history(ticketId,at,status,note,speaker,senderId,recipient,text) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(id, at, status, note, speaker, senderId, recipient, text)
  },
}
