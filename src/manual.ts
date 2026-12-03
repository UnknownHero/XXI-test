import type { Service } from './domain/ticket.ts'
import { registerChatTicket } from './features/intake/requests.ts'
import { EngineError, requireActor, ticketDetail } from './engine/api'
import { remember, transaction } from './engine/db'
import { manualReview } from './infrastructure/sqlite/repositories/manual-review.ts'
import { withdrawUnattemptedDelivery } from './infrastructure/sqlite/outbox.ts'
import { setSettings } from './engine/telemetry'

export function pauseAgent(actorId: string, seconds: number) {
  if (requireActor(actorId).role !== 'dispatcher')
    throw new EngineError(403, 'Доступность агента меняет диспетчер.')
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400)
    throw new EngineError(400, 'Укажите длительность от 1 до 86400 секунд.')
  return setSettings({ agentEnabled: false, agentPausedUntil: Date.now() + seconds * 1000 })
}

export function takeOverTicket(actorId: string, id: string, expectedVersion?: number) {
  const actor = requireActor(actorId)
  if (actor.role === 'service')
    throw new EngineError(403, 'Ручную проверку назначает автор или диспетчер.')
  return transaction(() => {
    const ticket = ticketDetail(actorId, id)
    if (actor.role === 'admin' && ticket.author !== actor.id)
      throw new EngineError(403, 'Передать заявку диспетчеру может её автор.')
    if (expectedVersion !== undefined && ticket.decisionVersion !== expectedVersion)
      throw new EngineError(409, 'Заявка изменилась. Выберите получателя заново.')
    const claimManual = actor.role === 'dispatcher' && !ticket.dispatcherClaimed
    const deliveryStarted =
      ticket.attempts > 0 || ['delivered', 'in_progress', 'done'].includes(ticket.status)
    if (deliveryStarted) {
      if (actor.role !== 'dispatcher') {
        if (ticket.manual) return ticket
        throw new EngineError(
          409,
          'Доставка уже началась. Изменить маршрут в ручном режиме нельзя.',
        )
      }
      if (claimManual) {
        manualReview.claimThread(id, actor.name + ' принял(а) обсуждение заявки.')
      }
      return ticketDetail(actorId, id)
    }
    const canReopen =
      actor.role === 'dispatcher' &&
      (ticket.status === 'requested_info' || ticket.status === 'queued')
    if (ticket.manual && !claimManual && !canReopen) return ticket
    if (ticket.status === 'queued') withdrawUnattemptedDelivery(id)
    manualReview.takeOver(id, claimManual)
    if (claimManual) {
      remember(id, 'dispatcher_claimed', actor.name + ' принял(а) заявку для ручной маршрутизации.')
    }
    remember(
      id,
      'manual_review',
      claimManual
        ? 'Диспетчер выбирает дальнейшее действие.'
        : actor.name +
            ' передал(а) заявку на ручную проверку диспетчеру.' +
            (ticket.requestedService ? ' Запрошен отдел: ' + ticket.requestedService : ''),
    )
    return ticketDetail(actorId, id)
  })
}

export function takeOverChat(actorId: string, id: string, requestedService: Service | null = null) {
  const actor = requireActor(actorId)
  if (actor.role === 'service') throw new EngineError(403, 'Диалог доступен автору и диспетчеру.')
  return transaction(() => {
    const chat = manualReview.visibleChat(id, actor)
    if (!chat) throw new EngineError(404, 'Диалог не найден.')
    // A stale draft claim may arrive after handoff or routing. Only a ticket-level
    // command may take over an already registered ticket.
    if (chat.ticketId) return ticketDetail(actorId, chat.ticketId)
    const messages = manualReview.userMessages(id)
    if (!messages.length) throw new EngineError(409, 'Сначала опишите проблему в диалоге.')
    const content = messages.join('\n')
    // The full transcript remains attached to the ticket. Keep the queue description within its input limit.
    const text =
      content.length <= 4000
        ? content
        : content.slice(0, 1700) +
          '\n[… Полная переписка доступна в карточке …]\n' +
          content.slice(-2200)
    const ticket = registerChatTicket(String(chat.owner), {
      chatId: id,
      clinic: String(chat.clinic),
      text,
      registeredBy: actor.id,
    })
    if (requestedService !== null) manualReview.requestService(ticket.id, requestedService)
    manualReview.closeTurn(
      id,
      'Заявка ' + ticket.number + ' передана диспетчеру для ручной проверки.',
    )
    return takeOverTicket(actorId, ticket.id)
  })
}

export function dispatcherReply(actorId: string, id: string, text: string, eventId: string) {
  const actor = requireActor(actorId)
  if (actor.role !== 'dispatcher')
    throw new EngineError(403, 'Ответить от диспетчера может только диспетчер.')
  if (
    typeof text !== 'string' ||
    !text.trim() ||
    text.trim().length > 4000 ||
    typeof eventId !== 'string' ||
    !eventId.trim() ||
    eventId.length > 200
  )
    throw new EngineError(400, 'Для отправки нужны текст до 4000 символов и ключ сообщения.')
  const body = text.trim()
  const key = 'dispatcher:' + eventId
  return transaction(() => {
    const ticket = ticketDetail(actorId, id)
    const old = manualReview.priorReply(id, key)
    if (old !== null) {
      if (old !== body)
        throw new EngineError(409, 'Ключ сообщения уже использован для другого ответа.')
      return ticket
    }
    if (ticket.status !== 'review' && !ticket.dispatcherClaimed)
      throw new EngineError(409, 'Сначала возьмите обсуждение в работу.')
    manualReview.addReply(id, key, actor.id, actor.name + ' написал(а): ' + body, body)
    return ticketDetail(actorId, id)
  })
}
