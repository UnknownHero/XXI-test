import { randomUUID } from 'node:crypto'
import type { ChatTemplate } from '../knowledge-client'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  clinics,
  displayNumber,
  getDb,
  nextInboxSequence,
  remember,
  transaction,
  type Phase,
} from './db.ts'
import { routes, type Route, type Responder } from './routing.ts'
import { settings, pausedMessage } from './telemetry.ts'

export type Role = 'admin' | 'dispatcher' | 'service'
export type Status =
  'registered' | 'review' | 'requested_info' | 'queued' | 'delivered' | 'in_progress' | 'done'
export interface Account {
  id: string
  name: string
  role: Role
  clinic: string | null
  department: string | null
}
export interface Ticket {
  id: string
  eventId: string
  number: string
  title: string
  clinic: string
  author: string
  text: string
  status: Status
  phase: Phase
  manual: boolean
  originalText: string
  template: ChatTemplate | null
  suggestedResponder: Responder | null
  dispatcherClaimed: boolean
  agentPaused: boolean
  currentQuestion: string | null
  nextAttemptAt: string | null
  suggestionSource: string | null
  suggestion: Route | null
  reply: string | null
  route: Route | null
  attempts: number
  lastError: string | null
  createdAt: string
  updatedAt: string
}
export interface HistoryItem {
  at: string
  status: Phase | Status
  speaker: 'applicant' | 'dispatcher' | 'agent' | 'service' | null
  text: string | null
  attempt: number | null
  nextAttemptAt: string | null
  note: string
}
export class EngineError extends Error {
  statusCode: number
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
    this.statusCode = status
  }
}

const roster: Account[] = [
  ...['admin_mhc', 'admin_child', 'admin_rehab', 'admin_dental', 'admin_diag'].map((id, i) => ({
    id,
    name: ['Анна', 'Ирина', 'Олег', 'Нина', 'Лев'][i],
    role: 'admin' as const,
    clinic: clinics[i],
    department: null,
  })),
  { id: 'dispatcher', name: 'Елена', role: 'dispatcher', clinic: null, department: null },
  { id: 'it', name: 'Павел', role: 'service', clinic: null, department: 'ИТ' },
  { id: 'facilities', name: 'Илья', role: 'service', clinic: null, department: 'Эксплуатация' },
]
export function accounts() {
  return roster.map((account) => ({ ...account }))
}
export function requireActor(actorId: string) {
  const account = roster.find((account) => account.id === actorId)
  if (!account) throw new EngineError(401, 'Требуется вход в демо-кабинет.')
  return account
}
function needRole(actorId: string, role: Role) {
  const account = requireActor(actorId)
  if (account.role !== role) throw new EngineError(403, 'В этом кабинете действие недоступно.')
  return account
}
function input(value: string, label: string, max: number) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > max)
    throw new EngineError(400, label + ': требуется от 1 до ' + max + ' символов.')
  return value.trim()
}
// Rows written by earlier releases have no phase. Infer their current waiting
// state from the live ticket, keeping the historical timestamps and notes intact.
const oldQuestionMarker = 'запросил(а) уточнение. '
const expired = "leaseToken IS NOT NULL AND leaseUntil <= CAST(unixepoch('subsec')*1000 AS INTEGER)"
export const ticketPhaseSql = `CASE
    WHEN status IN ('registered','queued') AND ${expired}
      THEN CASE status WHEN 'registered' THEN 'analysis_retry' ELSE 'delivery_retry' END
    WHEN phase IS NOT NULL THEN phase
    WHEN status='registered' THEN CASE
      WHEN leaseToken IS NOT NULL THEN 'analysis_started'
      WHEN lastError IS NOT NULL THEN 'analysis_retry'
      WHEN EXISTS (SELECT 1 FROM ticket_history h WHERE h.ticketId=tickets.id AND h.status='registered'
                   AND instr(h.note,' добавил(а) уточнение: ')>0) THEN 'reanalysis_wait'
      ELSE 'analysis_wait' END
    WHEN status='review' THEN CASE suggestion WHEN 'Уточнение' THEN 'dispatcher_question_wait' ELSE 'dispatcher_route_wait' END
    WHEN status='requested_info' THEN 'author_wait'
    WHEN status='queued' THEN CASE WHEN leaseToken IS NOT NULL THEN 'delivery_started'
      WHEN lastError IS NOT NULL AND dueAt>0 THEN 'delivery_retry' ELSE 'delivery_wait' END
    WHEN status='delivered' THEN 'service_wait'
    ELSE status END`
const columns = `
  id,eventId,clinic,author,text,originalText,status,manual,dispatcherClaimed,suggestedResponder,suggestion,suggestionSource,reply,route,attempts,lastError,createdAt,updatedAt,
  COALESCE(fieldState,(SELECT k.template FROM chat_knowledge k JOIN inbox_entries i ON i.chat_id=k.chat_id WHERE i.ticket_id=tickets.id)) AS template,
  (SELECT printf('E%02d',i.seq) FROM inbox_entries i WHERE i.ticket_id=tickets.id) AS number,
  COALESCE((SELECT c.title FROM inbox_entries i JOIN chats c ON c.id=i.chat_id WHERE i.ticket_id=tickets.id),
    substr(replace(originalText,char(10),' '),1,72)) AS title,
  ${ticketPhaseSql} AS phase,
  CASE WHEN status='requested_info' THEN COALESCE(currentQuestion,(
    SELECT substr(h.note,instr(h.note,'${oldQuestionMarker}')+length('${oldQuestionMarker}'))
    FROM ticket_history h WHERE h.ticketId=tickets.id AND h.status='requested_info'
      AND instr(h.note,'${oldQuestionMarker}')>0 ORDER BY h.sequence DESC LIMIT 1)) WHEN status IN ('delivered','in_progress') THEN currentQuestion END AS currentQuestion,
  CASE WHEN status IN ('registered','queued') AND ${expired}
    THEN strftime('%Y-%m-%dT%H:%M:%fZ',leaseUntil/1000.0,'unixepoch')
    WHEN status IN ('registered','queued') AND dueAt>0 AND leaseToken IS NULL
    THEN strftime('%Y-%m-%dT%H:%M:%fZ',dueAt/1000.0,'unixepoch') END AS nextAttemptAt`

function historicalEvent(event: HistoryItem): HistoryItem {
  // Translate only signatures of actions explicitly recorded by the old writer.
  // Unknown notes retain their original code, text and timestamp.
  let status = event.status
  if (status === 'registered' && event.note.includes(' добавил(а) уточнение: '))
    status = 'author_replied'
  else if (status === 'registered' && event.note.endsWith('Повтор запланирован.'))
    status = 'analysis_retry'
  else if (status === 'review' && event.note.includes(' предложил маршрут «'))
    status = 'recommendation_ready'
  else if (status === 'requested_info' && event.note.includes(oldQuestionMarker))
    status = 'question_sent'
  else if (status === 'queued' && event.note.includes(' подтвердил(а) маршрут «'))
    status = 'route_confirmed'
  else if (status === 'queued' && event.note.endsWith('Повтор запланирован.'))
    status = 'delivery_retry'
  return { ...event, status }
}
export function ticketScope(actor: Account): { where: string; args: string[] } {
  if (actor.role === 'admin') return { where: 'tickets.clinic=?', args: [actor.clinic!] }
  if (actor.role === 'service')
    return {
      where: "tickets.route=? AND tickets.status IN ('queued','delivered','in_progress','done')",
      args: [actor.department!],
    }
  return { where: '1=1', args: [] }
}
export function listTickets(actorId: string): Ticket[] {
  const { where, args } = ticketScope(requireActor(actorId))
  const paused = !settings().agentEnabled
  return getDb()
    .prepare(
      'SELECT ' + columns + ' FROM tickets WHERE ' + where + ' ORDER BY createdAt DESC,rowid DESC',
    )
    .all(...args)
    .map((row) => ({
      ...row,
      manual: Boolean(row.manual),
      template: row.template ? JSON.parse(String(row.template)) : null,
      agentPaused: paused,
      dispatcherClaimed: Boolean(row.dispatcherClaimed),
    })) as unknown as Ticket[]
}
export type ChatMessage = {
  at: string | null
  role: 'user' | 'assistant'
  text: string
  source?: 'system' | 'fixture' | 'agent'
  model?: string
}
export function ticketDetail(
  actorId: string,
  id: string,
): Ticket & { history: HistoryItem[]; chatId: string | null; chatMessages: ChatMessage[] } {
  const { where, args } = ticketScope(requireActor(actorId))
  // One SQLite read snapshot keeps the current phase consistent with its timeline.
  const row = getDb()
    .prepare(
      `
    SELECT ${columns}, (SELECT i.chat_id FROM inbox_entries i WHERE i.ticket_id=tickets.id) AS chatId, (
      SELECT json_group_array(json_object('at', h.at, 'status', h.status, 'note', h.note,
        'attempt', h.attempt, 'nextAttemptAt', h.nextAttemptAt, 'speaker', h.speaker, 'text', h.text) ORDER BY h.sequence)
      FROM ticket_history h WHERE h.ticketId=tickets.id
    ) AS timeline FROM tickets WHERE id=? AND ${where}
  `,
    )
    .get(id, ...args)
  if (!row) throw new EngineError(404, 'Заявка недоступна в этом кабинете.')
  const { timeline, chatId, ...ticket } = row
  const history: HistoryItem[] = JSON.parse(String(timeline))
  const chatMessages = chatId ? transcript(String(chatId), id, String(ticket.number)) : []
  return {
    ...(ticket as unknown as Ticket),
    template: ticket.template ? JSON.parse(String(ticket.template)) : null,
    manual: Boolean(ticket.manual),
    dispatcherClaimed: Boolean(ticket.dispatcherClaimed),
    agentPaused: !settings().agentEnabled,
    history: history.map(historicalEvent),
    chatId: chatId ? String(chatId) : null,
    chatMessages,
  }
}

export function transcript(chatId: string, ticketId: string | null, number: string): ChatMessage[] {
  const rows = getDb()
    .prepare(
      `SELECT m.role,m.text,m.at,s.source,s.model FROM chat_messages m
    LEFT JOIN chat_message_sources s ON s.seq=m.seq WHERE m.chat_id=? ORDER BY m.seq`,
    )
    .all(chatId)
  return rows.map((row, index) => {
    let text = String(row.text)
    const at = row.at === null ? null : String(row.at)
    if (row.role === 'user') return { role: 'user', text, at }
    const system = index === 0 || (ticketId !== null && index === rows.length - 1)
    const source = (row.source ?? (system ? 'system' : 'fixture')) as ChatMessage['source']
    if (ticketId && source === 'system' && index === rows.length - 1) {
      text = text.replace(
        'Заявка ' + ticketId + ' зарегистрирована.',
        'Заявка ' + number + ' зарегистрирована.',
      )
    }
    return {
      role: 'assistant',
      text,
      at,
      source,
      ...(row.model ? { model: String(row.model) } : {}),
    }
  })
}
function awaitAnalysis(id: string, phase: 'analysis_wait' | 'reanalysis_wait', note: string) {
  const config = settings()
  if (config.agentEnabled) {
    remember(id, phase, note)
    return
  }
  const due = config.agentPausedUntil
  getDb()
    .prepare('UPDATE tickets SET dueAt=?,lastError=? WHERE id=?')
    .run(due ?? 0, pausedMessage, id)
  remember(id, phase, pausedMessage, null, due === null ? null : new Date(due).toISOString())
}

export function reserveEventId(actorId: string): string {
  needRole(actorId, 'admin')
  return transaction(() => {
    const db = getDb()
    const advance = db.prepare(`UPDATE form_event_counter SET last_number=last_number+1
      WHERE id=1 RETURNING printf('E%02d',last_number) AS eventId`)
    const used = db.prepare('SELECT 1 FROM tickets WHERE eventId=? LIMIT 1')
    let key: string
    do {
      key = String(advance.get()!.eventId)
    } while (used.get(key))
    return key
  })
}

export function createTicket(
  actorId: string,
  eventId: string,
  clinic: string,
  text: string,
  chatId?: string,
  registeredBy = actorId,
) {
  const actor = needRole(actorId, 'admin')
  if (actor.clinic !== clinic)
    throw new EngineError(403, 'Можно создавать заявки только своего филиала.')
  let key = input(eventId, 'Ключ события', 200)
  const body = input(text, 'Описание', 4000)
  return transaction(() => {
    const db = getDb()
    const prior = db
      .prepare('SELECT id,originalText FROM tickets WHERE clinic=? AND eventId=?')
      .get(clinic, key)
    let seq: number
    if (chatId) {
      const owned = db
        .prepare(
          `SELECT c.ticket_id,i.seq FROM chats c JOIN inbox_entries i ON i.chat_id=c.id
          WHERE c.id=? AND c.owner=? AND c.clinic=?`,
        )
        .get(chatId, actorId, clinic)
      if (!owned) throw new EngineError(404, 'Диалог недоступен.')
      if (owned.ticket_id)
        return { ...ticketDetail(actorId, String(owned.ticket_id)), duplicate: true }
      // A caller may have chosen the same external event key for an unrelated form.
      if (prior) key = 'dialog:' + randomUUID()
      seq = Number(owned.seq)
    } else if (prior) {
      if (prior.originalText !== body)
        throw new EngineError(409, 'Этот ключ события уже использован для другого текста.')
      return { ...ticketDetail(actorId, String(prior.id)), duplicate: true }
    } else {
      seq = nextInboxSequence(db)
    }
    const id = displayNumber(seq)
    const at = new Date().toISOString()
    db.prepare(
      `INSERT INTO tickets(id,eventId,clinic,author,originalText,text,status,createdAt,updatedAt)
                VALUES (?,?,?,?,?,?,'registered',?,?)`,
    ).run(id, key, clinic, actorId, body, body, at, at)
    if (chatId) {
      const linked = db
        .prepare('UPDATE inbox_entries SET ticket_id=? WHERE chat_id=? AND ticket_id IS NULL')
        .run(id, chatId)
      if (linked.changes !== 1)
        throw new EngineError(409, 'Не удалось связать заявку с номером диалога.')
      db.prepare('UPDATE chats SET ticket_id=?,draft=NULL WHERE id=?').run(id, chatId)
    } else {
      db.prepare('INSERT INTO inbox_entries(seq,ticket_id) VALUES (?,?)').run(seq, id)
    }
    remember(id, 'registered', requireActor(registeredBy).name + ' зарегистрировал(а) обращение.')
    awaitAnalysis(id, 'analysis_wait', 'Заявка ожидает свободного обработчика для разбора.')
    return { ...ticketDetail(actorId, id), duplicate: false }
  })
}
export function decide(actorId: string, id: string, route: string, note = '') {
  const actor = needRole(actorId, 'dispatcher')
  if (!routes.includes(route as Route)) throw new EngineError(400, 'Неизвестный маршрут.')
  if (typeof note !== 'string' || note.length > 2000)
    throw new EngineError(400, 'Комментарий должен быть не длиннее 2000 символов.')
  const clarify = route === 'Уточнение'
  if (clarify) input(note, 'Вопрос администратору', 2000)
  return transaction(() => {
    const ticket = ticketDetail(actorId, id)
    if (ticket.status !== 'review')
      throw new EngineError(409, 'Заявка уже обработана или ещё не готова к проверке.')
    const status = clarify ? 'requested_info' : 'queued'
    getDb()
      .prepare(
        'UPDATE tickets SET status=?,route=?,currentQuestion=?,dueAt=0,lastError=NULL,updatedAt=? WHERE id=?',
      )
      .run(
        status,
        clarify ? null : route,
        clarify ? note.trim() : null,
        new Date().toISOString(),
        id,
      )
    if (clarify) {
      const recipient = requireActor(ticket.author).name + ' (' + ticket.clinic + ')'
      remember(
        id,
        'question_sent',
        actor.name + ' направил(а) вопрос автору ' + recipient + ': ' + note.trim(),
        null,
        null,
        { speaker: 'dispatcher', text: note.trim() },
      )
      remember(id, 'author_wait', 'Ожидается ответ автора: ' + recipient + '.')
    } else {
      remember(
        id,
        'route_confirmed',
        actor.name + ' подтвердил(а) маршрут «' + route + '». ' + note.trim(),
      )
      remember(id, 'delivery_wait', 'Заявка ожидает отправки в очередь службы «' + route + '».')
    }
    return ticketDetail(actorId, id)
  })
}
export function clarify(actorId: string, id: string, text: string) {
  const actor = needRole(actorId, 'admin')
  const more = input(text, 'Уточнение', 2000)
  return transaction(() => {
    const ticket = ticketDetail(actorId, id)
    if (ticket.author !== actorId) throw new EngineError(403, 'Уточнить может автор обращения.')
    if (ticket.status !== 'requested_info')
      throw new EngineError(409, 'Для этой заявки уточнение не запрошено.')
    const body = ticket.text + '\nУточнение: ' + more
    if (body.length > 8000) throw new EngineError(400, 'Общее описание превышает 8000 символов.')
    getDb()
      .prepare(
        `UPDATE tickets SET text=?,status=CASE WHEN manual=1 THEN 'review' ELSE 'registered' END,currentQuestion=NULL,suggestion=NULL,suggestedResponder=NULL,suggestionSource=NULL,analysisAttempts=0,reply=NULL,route=NULL,
                    dueAt=0,lastError=NULL,updatedAt=? WHERE id=?`,
      )
      .run(body, new Date().toISOString(), id)
    remember(id, 'author_replied', actor.name + ' ответил(а) на вопрос: ' + more, null, null, {
      speaker: 'applicant',
      text: more,
    })
    if (ticket.manual)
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
    const next: Status = expectedStatus === 'delivered' ? 'in_progress' : 'done'
    getDb()
      .prepare('UPDATE tickets SET status=?,updatedAt=? WHERE id=?')
      .run(next, new Date().toISOString(), id)
    remember(
      id,
      next,
      actor.name + (next === 'done' ? ' завершил(а) работу.' : ' принял(а) в работу.'),
    )
    return ticketDetail(actorId, id)
  })
}
export function retryDelivery(actorId: string) {
  const actor = needRole(actorId, 'dispatcher')
  return transaction(() => {
    const db = getDb()
    const rows = db
      .prepare("SELECT id FROM tickets WHERE status='queued' AND dueAt>0 AND leaseUntil<=?")
      .all(Date.now())
    const reset = db.prepare('UPDATE tickets SET dueAt=0 WHERE id=?')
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
export function report(actorId: string) {
  needRole(actorId, 'dispatcher')
  const sql = readFileSync(resolve('report.sql'), 'utf8')
  return getDb().prepare(sql).all() as unknown as { clinic: string; pending: number }[]
}
