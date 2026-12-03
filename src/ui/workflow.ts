import type { InboxItem, Ticket } from './shared'

// History contains both instantaneous events and phases in which a ticket can remain.
export const phaseNames: Record<string, string> = {
  agent_unavailable: 'Агент недоступен',
  draft: 'Черновик',
  chat_pending: 'Помощник готовит ответ',
  chat_error: 'Ждёт повторного ответа помощника',
  dispatcher_replied: 'Сообщение диспетчера',
  dispatcher_claimed: 'Диспетчер взял в работу',
  manual_review: 'У диспетчера на ручной обработке',
  agent_delegated: 'Диспетчер передал заявку ИИ-помощнику',
  registered: 'Зарегистрирована',
  analysis_wait: 'Ждёт разбора',
  analysis_started: 'Идёт разбор',
  analysis_retry: 'Ждёт повтора после ошибки разбора',
  recommendation_ready: 'Рекомендация готова',
  dispatcher_route_wait: 'Ждёт подтверждения маршрута',
  dispatcher_question_wait: 'Ждёт отправки вопроса диспетчером',
  question_sent: 'Вопрос отправлен автору',
  author_wait: 'Ждёт ответа автора',
  author_replied: 'Автор ответил',
  reanalysis_wait: 'Ждёт повторного разбора',
  route_confirmed: 'Маршрут подтверждён',
  delivery_wait: 'Ждёт доставки',
  delivery_started: 'Идёт доставка',
  delivery_retry: 'Ждёт повторной доставки',
  delivery_conflict: 'Требуется сверка с очередью',
  delivery_blocked: 'Доставка приостановлена',
  delivery_retry_requested: 'Запрошена повторная доставка',
  delivered: 'Доставлена',
  service_message: 'Сообщение исполнителя',
  service_wait: 'Ждёт исполнителя',
  in_progress: 'В работе',
  done: 'Завершена',
  // Historical records in the first schema contained only broad statuses.
  review: 'Передана на проверку',
  requested_info: 'Запрошено уточнение',
  queued: 'Поставлена в очередь доставки',
}
export const unavailableHelp = 'Можно передать диспетчеру или дождаться автоматического повтора.'
export function agentUnavailable(paused?: boolean, error?: string | null) {
  if (paused) return true
  if (!error) return false
  if (paused === undefined && error.startsWith('Агент выключен')) return true
  return (
    error.startsWith('Нет ответа от Pi.') ||
    /^Pi вернул HTTP (?:401|403|429|50[0234])\./u.test(error)
  )
}
export function inboxPhase(item: InboxItem): string {
  if (
    (item.kind === 'chat' || item.status === 'registered') &&
    agentUnavailable(item.agentPaused, item.lastError)
  )
    return 'agent_unavailable'
  return item.phase || item.status
}
export function phaseOf(t: Ticket): string {
  if (t.status === 'registered' && agentUnavailable(t.agentPaused, t.lastError))
    return 'agent_unavailable'
  if (t.phase) return t.phase
  switch (t.status) {
    case 'registered':
      return t.lastError ? 'analysis_retry' : 'analysis_wait'
    case 'review':
      return t.suggestion === 'Уточнение' ? 'dispatcher_question_wait' : 'dispatcher_route_wait'
    case 'requested_info':
      return 'author_wait'
    case 'queued':
      return t.lastError ? 'delivery_retry' : 'delivery_wait'
    case 'delivered':
      return 'service_wait'
    default:
      return t.status
  }
}
export function nextActor(t: Ticket): string {
  switch (t.status) {
    case 'requested_info':
      return 'Автор заявки'
    case 'review':
      return 'Диспетчер'
    case 'registered':
      return phaseOf(t) === 'agent_unavailable' ? 'Автор заявки или диспетчер' : 'Помощник'
    case 'queued':
      return ['delivery_conflict', 'delivery_blocked'].includes(phaseOf(t)) ? 'Диспетчер' : 'Сервис доставки'
    case 'delivered':
    case 'in_progress':
      return t.route ? 'Служба «' + t.route + '»' : 'Назначенная служба'
    default:
      return 'Обработка завершена'
  }
}
export function nextStep(t: Ticket): string {
  if (phaseOf(t) === 'agent_unavailable') return 'Заявка сохранена. ' + unavailableHelp
  const service = t.route ? 'Служба «' + t.route + '»' : 'Назначенная служба'
  switch (phaseOf(t)) {
    case 'manual_review':
      return 'Диспетчер выбирает, кому передать следующий шаг: ИИ-помощнику для разбора, автору для уточнения или отделу для исполнения.'
    case 'registered':
    case 'analysis_wait':
      return 'Помощник разберёт обращение и определит, кому передать следующий шаг.'
    case 'analysis_started':
      return 'Помощник анализирует описание. Результат появится в этой карточке.'
    case 'analysis_retry':
      return 'Заявка сохранена. Сервис разбора автоматически повторит запрос.'
    case 'author_replied':
    case 'reanalysis_wait':
      return 'Помощник повторно разберёт заявку с новыми сведениями и подготовит рекомендацию.'
    case 'recommendation_ready':
    case 'dispatcher_route_wait':
      return 'Диспетчер проверит рекомендацию и подтвердит либо изменит маршрут.'
    case 'dispatcher_question_wait':
      return 'Диспетчер проверит предложенный вопрос, при необходимости отредактирует его и отправит автору.'
    case 'question_sent':
    case 'author_wait':
      return 'Автор заявки из клиники «' + t.clinic + '» может ответить на вопрос в переписке.'
    case 'route_confirmed':
    case 'delivery_wait':
      return 'Сервис доставки передаст заявку в очередь назначенной службы.'
    case 'delivery_started':
      return 'Сервис доставки ждёт от очереди подтверждения приёма.'
    case 'delivery_blocked':
      return 'Диспетчер проверяет причину отказа и возобновляет доставку этой заявки после исправления.'
    case 'delivery_conflict':
      return 'В очереди уже есть задача с этим номером и другим содержимым. Диспетчер сверяет обе записи со службой и возобновляет доставку.'
    case 'delivery_retry_requested':
    case 'delivery_retry':
      return 'Заявка зарегистрирована. ' + service + ' пока не подтвердила получение. Система повторит доставку автоматически.'
    case 'delivered':
    case 'service_wait':
      return service + ' получила задачу. Исполнитель должен принять её в работу.'
    case 'in_progress':
      return service + ' выполняет задачу и отметит её завершение.'
    case 'done':
      return 'Исполнитель отметил завершение работы. Все действия сохранены в истории.'
    default:
      return 'Последние действия по заявке доступны в истории.'
  }
}
