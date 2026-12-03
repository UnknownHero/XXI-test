import { piReady, visibleAvailability } from './agent-availability'
import { agentInfo } from '../agent-client'
import { randomUUID } from 'node:crypto'
import { getCookie, setCookie, deleteCookie } from '@tanstack/react-start/server'
import {
  accounts,
  createTicket,
  reserveEventId,
  listTickets,
  ticketDetail,
  decide,
  clarify,
  advance,
  report,
  retryDelivery,
} from '../engine/api'
import { getDb } from '../engine/db'
import {
  createKnowledge,
  deleteKnowledge,
  listKnowledge,
  updateKnowledge,
  verifyKnowledge,
} from '../knowledge-client'
import { serviceReply } from '../service-reply'
import { answerDeliveredSupplement } from '../delivered-supplement'
import { manualFormOptions, submitManualForm } from '../manual-form'
import { hydratedTicketDetail } from '../typed-details'
import { dispatcherReply, pauseAgent, takeOverChat, takeOverTicket } from '../manual'
import { knowledgeActivity } from '../engine/knowledge-activity'
import { listInbox } from '../engine/inbox'
import { diagnostics, settings, setSettings, summary } from '../engine/telemetry'
import { listChats, newChat, getChat, say, confirmChat } from '../chat'
import type { RequestCommand } from './actions'

const cookieName = 'clinic_desk_session'
const maxAge = 8 * 60 * 60
function sessions() {
  const db = getDb()
  db.exec(
    'CREATE TABLE IF NOT EXISTS demo_sessions (token TEXT PRIMARY KEY, actor TEXT NOT NULL, expires INTEGER NOT NULL)',
  )
  return db
}
function sessionActor() {
  const token = getCookie(cookieName)
  if (!token) return null
  const row = sessions()
    .prepare('SELECT actor FROM demo_sessions WHERE token = ? AND expires > ?')
    .get(token, Date.now())
  return accounts().find((account) => account.id === row?.actor) ?? null
}
function endSession() {
  const token = getCookie(cookieName)
  if (token) sessions().prepare('DELETE FROM demo_sessions WHERE token = ?').run(token)
  deleteCookie(cookieName, { path: '/' })
}
function login(accountId: string) {
  const actor = accounts().find((a) => a.id === accountId)
  if (!actor) throw new Error('Сотрудник не найден')
  endSession()
  const token = randomUUID()
  const db = sessions()
  db.prepare('DELETE FROM demo_sessions WHERE expires <= ?').run(Date.now())
  db.prepare('INSERT INTO demo_sessions VALUES (?, ?, ?)').run(
    token,
    actor.id,
    Date.now() + maxAge * 1000,
  )
  setCookie(cookieName, token, { httpOnly: true, sameSite: 'strict', path: '/', maxAge })
  return actor
}
async function queueRequest(path: string, mode?: string) {
  const root = process.env.QUEUE_URL ?? 'http://127.0.0.1:8765'
  const response = await fetch(new URL(path, root), {
    method: mode ? 'POST' : 'GET',
    headers: {
      'X-Queue-Key': process.env.QUEUE_KEY ?? 'demo-queue-key',
      'Content-Type': 'application/json',
    },
    body: mode ? JSON.stringify({ mode }) : undefined,
    signal: AbortSignal.timeout(3000),
  }).catch(() => {
    throw new Error('Нет соединения с тестовой очередью. Регистрация заявок доступна.')
  })
  if (!response.ok) throw new Error('Очередь вернула HTTP ' + response.status)
  return response.json()
}
export async function handle(input: RequestCommand) {
  const field = (name: string) => {
    const value = input[name]
    if (typeof value !== 'string') throw new Error('Ожидается текстовое поле ' + name)
    return value
  }
  if (input.op === 'login') return login(field('accountId'))
  if (input.op === 'logout') {
    endSession()
    return null
  }
  const actor = sessionActor()
  if (input.op === 'boot') return { accounts: accounts(), actor, agent: agentInfo() }
  if (!actor) throw new Error('Выберите сотрудника для входа')
  const who = actor.id
  switch (input.op) {
    case 'inbox': {
      const feed = listInbox(who, typeof input.cursor === 'string' ? input.cursor : undefined, 20)
      if (
        !feed.items.some(
          (i) => (i.kind === 'chat' || i.status === 'registered') && !i.agentPaused,
        ) ||
        (await piReady())
      )
        return feed
      return {
        ...feed,
        items: feed.items.map((i) =>
          i.kind === 'chat' || i.status === 'registered' ? { ...i, agentPaused: true } : i,
        ),
      }
    }
    case 'manualFormOptions':
    case 'manualFormSubmit': {
      const kind = field('kind')
      if (kind !== 'ticket' && kind !== 'chat') throw new Error('Неизвестный вид обращения.')
      const target = { kind, id: field('id') } as const
      return input.op === 'manualFormOptions'
        ? manualFormOptions(who, target)
        : submitManualForm(who, target, input.payload)
    }
    case 'dispatcherDraft': {
      if (actor.role !== 'dispatcher') throw new Error('Операция доступна диспетчеру.')
      const id = field('id')
      const row = getDb().prepare("SELECT owner FROM chats WHERE id=? AND EXISTS(SELECT 1 FROM chat_messages m WHERE m.chat_id=chats.id AND m.role='user')").get(id)
      if (!row) throw new Error('Диалог пока не содержит обращения.')
      return getChat(String(row.owner), id)
    }
    case 'dispatcherReply':
      return dispatcherReply(who, field('id'), field('text'), field('eventId'))
    case 'manual':
      return typeof input.chatId === 'string'
        ? takeOverChat(who, field('chatId'))
        : takeOverTicket(who, field('id'))
    case 'knowledgeList':
    case 'knowledgeSave':
    case 'knowledgeVerify':
    case 'knowledgeDelete': {
      if (actor.role !== 'dispatcher') throw new Error('Базой знаний управляет диспетчер.')
      if (input.op === 'knowledgeList') return listKnowledge()
      const version = Number(input.version)
      if (
        (input.op !== 'knowledgeSave' || input.id !== undefined) &&
        (!Number.isSafeInteger(version) || version < 1)
      )
        throw new Error('Обновите список шаблонов и повторите действие.')
      if (input.op === 'knowledgeDelete') return deleteKnowledge(field('id'), version)
      if (input.op === 'knowledgeVerify') return verifyKnowledge(field('id'), version)
      if (!Array.isArray(input.fields) || !input.fields.every((f) => typeof f === 'string'))
        throw new Error('Проверьте поля шаблона.')
      if ('fieldSpecs' in input && !Array.isArray(input.fieldSpecs)) throw new Error('Проверьте конструктор полей.')
      const body = {
        title: field('title'),
        description: field('description'),
        fields: input.fields as string[],
        ...(Array.isArray(input.fieldSpecs) ? {fieldSpecs: input.fieldSpecs as import('../field-schema').FieldSpec[]} : {}),
      }
      return input.id === undefined
        ? createKnowledge(body)
        : updateKnowledge(field('id'), body, version)
    }
    case 'technical':
      return summary(actor)
    case 'technicalUpdate': {
      if (actor.role !== 'dispatcher') throw new Error('Настройки меняет диспетчер.')
      if ('pauseSeconds' in input) {
        if (typeof input.pauseSeconds !== 'number')
          throw new Error('Укажите длительность паузы в секундах.')
        pauseAgent(who, input.pauseSeconds)
        return summary(actor)
      }
      const patch: Partial<ReturnType<typeof settings>> = {}
      for (const key of ['agentEnabled', 'autoDispatch'] as const) {
        if (!(key in input)) continue
        if (typeof input[key] !== 'boolean')
          throw new Error('Некорректное положение переключателя.')
        patch[key] = input[key]
      }
      for (const key of ['manualMinutes', 'hourlyRub'] as const) {
        if (!(key in input)) continue
        const n = input[key]
        if (
          typeof n !== 'number' ||
          !Number.isFinite(n) ||
          n <= 0 ||
          n > (key === 'manualMinutes' ? 1440 : 1_000_000)
        )
          throw new Error('Проверьте время и стоимость часа. Значения должны быть положительными.')
        patch[key] = n
      }
      const previous = settings()
      setSettings(patch)
      if (patch.agentEnabled && !previous.agentEnabled)
        getDb()
          .prepare("UPDATE tickets SET dueAt=0 WHERE status='registered' AND leaseToken IS NULL")
          .run()
      return summary(actor)
    }
    case 'diagnostics': {
      const { manualMinutes, hourlyRub } = settings()
      const manualBaselineRub = (manualMinutes * hourlyRub) / 60
      if (typeof input.id === 'string') {
        const ticket = ticketDetail(who, input.id)
        return {
          ...diagnostics(ticket.id, ticket.chatId),
          manualBaselineRub,
          history: ticket.history,
          knowledgeActivity: knowledgeActivity(ticket.chatId),
        }
      }
      const chat = getChat(who, field('chatId'))
      return {
        ...diagnostics('', chat.id),
        manualBaselineRub,
        history: [],
        knowledgeActivity: knowledgeActivity(chat.id),
      }
    }
    case 'supplement':
      return answerDeliveredSupplement(who,field('id'),field('key'),Number(input.revision),field('text'))
    case 'reserveEventId':
      return reserveEventId(who)
    case 'submit':
      return createTicket(who, field('eventId'), field('clinic'), field('text'))
    case 'list':
      return listTickets(who)
    case 'detail':
      return visibleAvailability(await hydratedTicketDetail(who, field('id')))
    case 'decide': {
      const route = field('route')
      if (route !== 'ИТ' && route !== 'Эксплуатация' && route !== 'Уточнение')
        throw new Error('Неизвестный маршрут')
      return decide(who, field('id'), route, typeof input.note === 'string' ? input.note : '')
    }
    case 'clarify':
      return clarify(who, field('id'), field('text'))
    case 'serviceReply':
      if (typeof input.move !== 'boolean') throw new Error('Укажите действие службы.')
      return serviceReply(
        who,
        field('id'),
        field('key'),
        field('expectedStatus'),
        field('text'),
        input.move,
      )
    case 'advance':
      return advance(who, field('id'), field('expectedStatus'))
    case 'report':
      return report(who)
    case 'chats':
      return listChats(who)
    case 'chat':
      return visibleAvailability(getChat(who, field('id')))
    case 'newChat':
      return visibleAvailability(newChat(who))
    case 'say':
      return say(who, field('id'), field('text'), field('messageId'))
    case 'confirmChat':
      return confirmChat(who, field('id'), field('draftVersion'))
    case 'retry':
    case 'queue':
    case 'queueMode': {
      if (actor.role !== 'dispatcher') throw new Error('Операция доступна диспетчеру')
      if (input.op === 'retry') return retryDelivery(who)
      if (input.op === 'queue') {
        const tickets = listTickets(who)
        const pending = tickets.filter((ticket) => ticket.status === 'queued')
        const numbers = new Map(tickets.map((ticket) => [ticket.id, ticket.number]))
        let queue
        try {
          queue = await queueRequest('/tasks')
        } catch (error) {
          return {
            mode: null,
            tasks: [],
            pending,
            receiverError: error instanceof Error ? error.message : 'Приёмник недоступен.',
          }
        }
        return {
          ...queue,
          pending,
          receiverError: null,
          tasks: queue.tasks.map((task: { ticket_id: string }) => ({
            ...task,
            number: numbers.get(task.ticket_id) ?? null,
          })),
        }
      }
      const mode = field('mode')
      if (!['up', 'down', 'drop_ack'].includes(mode)) throw new Error('Неизвестный режим очереди')
      return queueRequest('/mode', mode)
    }
    default:
      throw new Error('Неизвестная операция')
  }
}
