import { EngineError, requireText } from '../../engine/errors.ts'
import { remember, transaction } from '../../infrastructure/sqlite/ledger.ts'
import { ticketDetail } from '../../infrastructure/sqlite/tickets.ts'
import { dispatch } from '../../infrastructure/sqlite/repositories/dispatch.ts'
import { needRole } from '../access/accounts.ts'
import { awaitAnalysis } from '../intake/analysis.ts'

export function clarify(
  actorId: string,
  id: string,
  text: string,
  expectedVersion?: number,
  recipient?: 'agent',
) {
  const actor = needRole(actorId, 'admin')
  const more = requireText(text, 'Уточнение', 2000)
  return transaction(() => {
    const ticket = ticketDetail(actorId, id)
    if (ticket.author !== actorId) throw new EngineError(403, 'Уточнить может автор обращения.')
    if (expectedVersion !== undefined && ticket.decisionVersion !== expectedVersion)
      throw new EngineError(409, 'Вопрос изменился. Обновите карточку.')
    if (ticket.status !== 'requested_info')
      throw new EngineError(409, 'Для этой заявки уточнение не запрошено.')
    const body = ticket.text + '\nУточнение: ' + more
    if (body.length > 8000) throw new EngineError(400, 'Общее описание превышает 8000 символов.')
    const target = recipient ?? (ticket.manual ? 'dispatcher' : 'agent')
    dispatch.clarify(id, body, recipient === 'agent')
    remember(id, 'author_replied', actor.name + ' ответил(а) на вопрос: ' + more, null, null, {
      speaker: 'applicant',
      recipient: target,
      senderId: actor.id,
      text: more,
    })
    if (target === 'dispatcher')
      remember(id, 'manual_review', 'Ответ автора передан диспетчеру для ручного решения.')
    else awaitAnalysis(id, 'reanalysis_wait', 'Уточнённая заявка ожидает повторного разбора.')
    return ticketDetail(actorId, id)
  })
}

export function advance(actorId: string, id: string, expectedStatus: string) {
  const actor = needRole(actorId, 'service')
  return transaction(() => {
    const ticket = ticketDetail(actorId, id)
    if (expectedStatus !== 'delivered' && expectedStatus !== 'in_progress')
      throw new EngineError(400, 'Требуется исходный статус перехода.')
    if (
      ticket.status === 'done' ||
      (expectedStatus === 'delivered' && ticket.status === 'in_progress')
    )
      return ticket
    if (ticket.status !== expectedStatus)
      throw new EngineError(409, 'Обновите карточку перед переходом.')
    const next = expectedStatus === 'delivered' ? 'in_progress' : 'done'
    dispatch.advanceService(id, next)
    remember(
      id,
      next,
      actor.name + (next === 'done' ? ' завершил(а) работу.' : ' принял(а) в работу.'),
    )
    return ticketDetail(actorId, id)
  })
}
