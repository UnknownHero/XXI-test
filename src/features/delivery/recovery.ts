import { EngineError } from '../../engine/errors.ts'
import { remember, transaction } from '../../infrastructure/sqlite/ledger.ts'
import { work } from '../../infrastructure/sqlite/repositories/work.ts'
import { ticketDetail } from '../../infrastructure/sqlite/tickets.ts'
import { needRole } from '../access/accounts.ts'

export function retryAfterReconciliation(actorId: string, id: string, attempt: number) {
  const dispatcher = needRole(actorId, 'dispatcher')
  if (!Number.isSafeInteger(attempt) || attempt < 1)
    throw new EngineError(400, 'Не указан номер сверенной попытки.')
  return transaction(() => {
    if (!work.resumeReconciled(id, attempt))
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
    const ids = work.expediteDelayed(Date.now())
    for (const id of ids) {
      remember(
        id,
        'delivery_retry_requested',
        actor.name + ' запросил(а) досрочный повтор доставки.',
      )
      remember(id, 'delivery_wait', 'Заявка готова к следующей попытке отправки.')
    }
    return ids.length
  })
}
