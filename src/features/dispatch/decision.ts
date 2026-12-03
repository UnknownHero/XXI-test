import { getDb, remember, transaction } from '../../engine/db.ts'
import { EngineError, requireText } from '../../engine/errors.ts'
import { needRole, requireActor } from '../access/accounts.ts'
import { ticketDetail } from '../../infrastructure/sqlite/tickets.ts'
import { dispatchSql } from '../../infrastructure/sqlite/queries/dispatch.ts'
import { enqueueDelivery } from '../../infrastructure/sqlite/outbox.ts'
import { routes } from '../../domain/ticket.ts'
import type { DispatchDecision } from '../../domain/dispatch.ts'

type DecisionMaker =
  { kind: 'agent'; name: string } | { kind: 'dispatcher'; id: string; name: string }

/** The caller owns the transaction containing the recommendation or a dispatcher's decision. */
export function applyDispatchDecision(
  id: string,
  decision: DispatchDecision,
  maker: DecisionMaker,
  expectedVersion?: number,
) {
  const db = getDb()
  if (!db.isTransaction) throw new Error('Для применения решения нужна транзакция.')
  const delivery = decision.kind === 'deliver'
  const updated = db
    .prepare(dispatchSql.decide)
    .get(
      delivery ? 'queued' : 'requested_info',
      delivery ? decision.service : null,
      delivery ? null : decision.question,
      new Date().toISOString(),
      id,
      expectedVersion ?? null,
      expectedVersion ?? null,
    )
  if (!updated) {
    if (!db.prepare(dispatchSql.exists).get(id))
      throw new EngineError(404, 'Заявка недоступна в этом кабинете.')
    throw new EngineError(
      409,
      'Заявка уже обработана, изменилась или ещё не готова. Обновите карточку.',
    )
  }

  db.prepare(dispatchSql.recordDecision).run(
    new Date().toISOString(),
    maker.kind === 'agent' ? 'auto' : maker.id,
    decision.kind === 'deliver' ? decision.service : 'Уточнение',
    decision.kind === 'deliver' ? decision.note : decision.question,
    id,
  )
  if (decision.kind === 'deliver') {
    enqueueDelivery(id)
    const sender =
      maker.kind === 'agent'
        ? 'Автодиспетчер назначил службу'
        : maker.name + ' подтвердил(а) маршрут'
    remember(id, 'route_confirmed', sender + ' «' + decision.service + '». ' + decision.note)
    remember(
      id,
      'delivery_wait',
      'Заявка ожидает отправки в очередь службы «' + decision.service + '».',
    )
    return
  }

  const recipient = requireActor(String(updated.author)).name + ' (' + updated.clinic + ')'
  const verb = maker.kind === 'agent' ? ' направил вопрос автору ' : ' направил(а) вопрос автору '
  remember(
    id,
    'question_sent',
    maker.name + verb + recipient + ': ' + decision.question,
    null,
    null,
    {
      speaker: maker.kind,
      text: decision.question,
    },
  )
  remember(id, 'author_wait', 'Ожидается ответ автора: ' + recipient + '.')
}

export function decide(
  actorId: string,
  id: string,
  route: string,
  note = '',
  expectedVersion?: number,
) {
  const actor = needRole(actorId, 'dispatcher')
  const selected = routes.find((candidate) => candidate === route)
  if (!selected) throw new EngineError(400, 'Неизвестный маршрут.')
  if (typeof note !== 'string' || note.length > 2000)
    throw new EngineError(400, 'Комментарий должен быть не длиннее 2000 символов.')
  const decision: DispatchDecision =
    selected === 'Уточнение'
      ? { kind: 'ask', question: requireText(note, 'Вопрос администратору', 2000) }
      : {
          kind: 'deliver',
          service: selected,
          note: note.trim() ? requireText(note, 'Комментарий', 2000) : '',
        }
  return transaction(() => {
    applyDispatchDecision(
      id,
      decision,
      { kind: 'dispatcher', id: actor.id, name: actor.name },
      expectedVersion,
    )
    return ticketDetail(actorId, id)
  })
}
