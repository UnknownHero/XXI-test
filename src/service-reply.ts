import { serviceSql as sql } from './infrastructure/sqlite/queries/service.ts'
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
    const previous = db.prepare(sql.prior).get(id, actorId, key)
    if (previous) {
      if (previous.signature !== signature)
        throw new EngineError(409, 'С этим ключом уже принят другой ответ.')
      return ticket
    }
    if (ticket.status !== expectedStatus)
      throw new EngineError(409, 'Этап заявки изменился. Обновите переписку.')
    if (body) {
      const now = new Date().toISOString()
      db.prepare(sql.message).run(id, now, actor.name + ' · ' + actor.department, body)
      db.prepare(sql.touch).run(now, id)
    }
    if (move) advance(actorId, id, expectedStatus)
    db.prepare(sql.record).run(id, actorId, key, signature)
    return ticketDetail(actorId, id)
  })
}
