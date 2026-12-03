import { createHash } from 'node:crypto'
import { advance, EngineError, requireActor, ticketDetail } from './engine/api'
import { getDb, transaction } from './engine/db'

export function serviceReply(
  actorId: string,
  id: string,
  key: string,
  expectedStatus: string,
  text: string,
  move: boolean,
) {
  const actor = requireActor(actorId)
  if (actor.role !== 'service') throw new EngineError(403, 'Ответить может назначенная служба.')
  const body = text.trim()
  if (
    !key ||
    key.length > 200 ||
    (!body && !move) ||
    body.length > 2000 ||
    !['delivered', 'in_progress'].includes(expectedStatus)
  )
    throw new EngineError(400, 'Проверьте этап и текст ответа.')
  const signature = createHash('sha256')
    .update(JSON.stringify([expectedStatus, body, move]))
    .digest('hex')
  return transaction(() => {
    const db = getDb()
    const ticket = ticketDetail(actorId, id)
    if (ticket.route !== actor.department)
      throw new EngineError(403, 'Ответить может назначенная служба.')
    db.exec(
      'CREATE TABLE IF NOT EXISTS service_reply_receipts(ticketId TEXT REFERENCES tickets(id), actor TEXT, event TEXT, signature TEXT NOT NULL, PRIMARY KEY(ticketId,actor,event))',
    )
    const previous = db
      .prepare(
        'SELECT signature FROM service_reply_receipts WHERE ticketId=? AND actor=? AND event=?',
      )
      .get(id, actorId, key)
    if (previous) {
      if (previous.signature !== signature)
        throw new EngineError(409, 'С этим ключом уже принят другой ответ.')
      return ticket
    }
    if (ticket.status !== expectedStatus)
      throw new EngineError(409, 'Этап заявки изменился. Обновите переписку.')
    if (body) {
      const now = new Date().toISOString()
      db.prepare(
        "INSERT INTO ticket_history(ticketId,at,status,note,speaker,text) VALUES(?,?,'service_message',?,'service',?)",
      ).run(id, now, actor.name + ' · ' + actor.department, body)
      db.prepare('UPDATE tickets SET updatedAt=? WHERE id=?').run(now, id)
    }
    if (move) advance(actorId, id, expectedStatus)
    db.prepare('INSERT INTO service_reply_receipts VALUES(?,?,?,?)').run(
      id,
      actorId,
      key,
      signature,
    )
    return ticketDetail(actorId, id)
  })
}
