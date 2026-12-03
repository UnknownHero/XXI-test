import { EngineError } from '../../engine/errors.ts'
import { getDb, remember, transaction } from '../../infrastructure/sqlite/ledger.ts'
import { workerSql } from '../../infrastructure/sqlite/queries/worker.ts'
import { ticketDetail } from '../../infrastructure/sqlite/tickets.ts'
import { needRole } from '../access/accounts.ts'

export function retryAfterReconciliation(actorId: string, id: string, attempt: number) {
  const dispatcher = needRole(actorId, 'dispatcher')
  if (!Number.isSafeInteger(attempt) || attempt < 1)
    throw new EngineError(400, 'Не указан номер сверенной попытки.')
  return transaction(() => {
    const row = getDb().prepare(workerSql.reconcile).run(id, attempt)
    if (row.changes !== 1)
      throw new EngineError(409, 'Обновите карточку. Состояние доставки уже изменилось.')
    remember(
      id,
      'delivery_retry_requested',
      dispatcher.name + ' подтвердил(а) сверку с очередью.',
      attempt,
    )
    remember(id, 'delivery_wait', 'Доставка возобновлена с исходным номером заявки.')
    return ticketDetail(actorId, id)
  })
}

export function retryDelivery(actorId: string) {
  const actor = needRole(actorId, 'dispatcher')
  return transaction(() => {
    const db = getDb()
    const rows = db.prepare(workerSql.delayed).all(Date.now())
    const reset = db.prepare(workerSql.expedite)
    for (const row of rows) {
      const id = String(row.id)
      reset.run(id)
      remember(
        id,
        'delivery_retry_requested',
        actor.name + ' запросил(а) досрочный повтор доставки.',
      )
      remember(id, 'delivery_wait', 'Заявка готова к следующей попытке отправки.')
    }
    return rows.length
  })
}
