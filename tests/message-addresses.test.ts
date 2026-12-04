import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { answerDeliveredSupplement, beginDeliveredSupplement } from '../src/delivered-supplement.ts'
import type { HistoryItem } from '../src/domain/ticket-card.ts'
import { createTicket, decide, requireActor, ticketDetail } from '../src/engine/api.ts'
import { getDb } from '../src/engine/db.ts'
import { setSettings } from '../src/engine/telemetry.ts'
import { applyRecommendation } from '../src/features/dispatch/apply-recommendation.ts'
import { getRequestReceipt } from '../src/features/intake/requests.ts'
import { claim } from '../src/features/processing/lease.ts'
import { append, getChat, newChat } from '../src/infrastructure/sqlite/conversations.ts'
import {
  knowledgeActivity,
  recordKnowledgeActivity,
} from '../src/infrastructure/sqlite/knowledge-activity.ts'
import { submitManualForm } from '../src/manual-form.ts'
import { dispatcherReply, takeOverTicket } from '../src/manual.ts'
import { operations } from '../src/server/handler.server.ts'
import { serviceReply } from '../src/service-reply.ts'

const previous = process.env.DB_PATH
beforeEach(() => {
  process.env.DB_PATH = ':memory:'
})
afterEach(() => {
  getDb().close()
  if (previous === undefined) delete process.env.DB_PATH
  else process.env.DB_PATH = previous
})

const author = 'admin_mhc'
const register = () => createTicket(author, 'intake', 'МХЦ', 'Принтер не работает')
const addresses = (history: HistoryItem[], status: string) =>
  history
    .filter((h) => h.status === status)
    .map((h) => [h.speaker, h.senderId, h.recipient, h.text])

test('manual answers, decisions and thread notes retain their actual author and destination', async () => {
  const { id, number } = register()
  const target = { kind: 'ticket', id } as const
  const form = {
    requestId: 'amend',
    revision: 'registered:0',
    templateId: null,
    templateVersion: null,
    answers: {},
    text: 'У принтера',
  }
  const amended = await submitManualForm(author, target, form)
  assert.deepEqual(addresses(amended.history, 'author_replied'), [
    ['applicant', author, 'dispatcher', form.text],
  ])
  const asked = decide('dispatcher', id, 'Уточнение', 'Где?')
  assert.deepEqual(addresses(asked.history, 'question_sent'), [
    ['dispatcher', 'dispatcher', 'applicant', 'Где?'],
  ])
  const revision = getDb()
    .prepare(
      "SELECT max(sequence) n FROM ticket_history WHERE ticketId=? AND status='question_sent'",
    )
    .get(id)?.n
  const response = {
    ...form,
    requestId: 'answer',
    revision: `requested_info:${revision}`,
    text: 'В холле',
  }
  const answered = await submitManualForm(author, target, response)
  assert.deepEqual(await submitManualForm(author, target, response), answered)
  assert.deepEqual(addresses(answered.history, 'author_replied').at(-1), [
    'applicant',
    author,
    'dispatcher',
    response.text,
  ])
  dispatcherReply('dispatcher', id, 'Проверили', 'note')
  const noted = dispatcherReply('dispatcher', id, 'Проверили', 'note')
  assert.deepEqual(addresses(noted.history, 'dispatcher_replied'), [
    ['dispatcher', 'dispatcher', 'thread', 'Проверили'],
  ])
  const routed = decide('dispatcher', id, 'ИТ', 'Заменить кабель')
  assert.deepEqual(addresses(routed.history, 'route_confirmed'), [
    ['dispatcher', 'dispatcher', 'ИТ', 'Заменить кабель'],
  ])
  assert.deepEqual(addresses(routed.history, 'delivery_wait'), [[null, null, null, null]])
  // Delivery normally crosses an external queue. Start the rest of the test after acknowledgement.
  getDb().prepare("UPDATE tickets SET status='delivered' WHERE id=?").run(id)
  serviceReply('it', id, 'key', 'delivered', 'Начинаем', true)
  const moved = serviceReply('it', id, 'key', 'delivered', 'Начинаем', true)
  assert.deepEqual(addresses(moved.history, 'service_message'), [
    ['service', 'it', 'thread', 'Начинаем'],
  ])
  assert.deepEqual(addresses(moved.history, 'in_progress'), [[null, null, null, null]])
  const supplement = beginDeliveredSupplement(id, {
    id: 'room',
    title: 'Помещение',
    fields: ['Кабинет'],
    description: '',
    status: 'verified',
    missingFields: ['Кабинет'],
  })
  assert.deepEqual(addresses(supplement.history, 'question_sent').at(-1), [
    'agent',
    'auto',
    'applicant',
    supplement.currentQuestion,
  ])
  const answer = () => answerDeliveredSupplement(author, id, 'extra', 2, 'Кабинет — 302')
  const finished = await answer()
  assert.deepEqual(await answer(), finished)
  assert.deepEqual(addresses(finished.history, 'author_replied').at(-1), [
    'applicant',
    author,
    'thread',
    'Кабинет — 302',
  ])
  assert.throws(() => ticketDetail('facilities', id), { status: 404 })
  const receipt = getRequestReceipt(author, number)
  for (const field of ['senderId', 'recipient', 'history']) assert.ok(!(field in receipt))
})

test('the author can message only the currently assigned department, without changing its task', () => {
  const { id } = register()
  const note = { id, recipient: 'ИТ', text: 'Кабинет 302', eventId: 'room' }
  const post = (overrides = {}, actor = author) =>
    operations.messageDepartment.invoke({ ...note, ...overrides }, () => requireActor(actor))
  const outbox = () => getDb().prepare('SELECT * FROM delivery_outbox WHERE ticket_id=?').all(id)

  assert.throws(() => post(), { status: 409 })
  takeOverTicket('dispatcher', id)
  // Neither a recommendation nor a preference from a previous release grants access.
  getDb().prepare("UPDATE tickets SET suggestion='ИТ', requestedService='ИТ' WHERE id=?").run(id)
  assert.throws(() => post(), { status: 409 })
  const assigned = decide('dispatcher', id, 'ИТ')
  const task = outbox()
  assert.equal(task.length, 1)
  for (const actor of ['admin_child', 'dispatcher', 'it']) assert.throws(() => post({}, actor))
  assert.throws(() => post({ recipient: 'Эксплуатация' }), { status: 409 })
  assert.throws(() => post({ text: '  ' }), { status: 400 })
  const sent = post()
  assert.deepEqual(
    [sent.status, sent.phase, sent.route, sent.decisionVersion],
    [assigned.status, assigned.phase, assigned.route, assigned.decisionVersion],
  )
  assert.deepEqual(outbox(), task)
  assert.deepEqual(addresses(ticketDetail('it', id).history, 'author_message'), [
    ['applicant', author, 'ИТ', note.text],
  ])
  assert.deepEqual(post(), sent)
  assert.throws(() => post({ text: 'Другой кабинет' }), { status: 409 })

  const withdrawn = takeOverTicket('dispatcher', id)
  assert.equal(withdrawn.route, null)
  assert.deepEqual(post(), withdrawn) // exact receipt replay only
  assert.throws(() => post({ eventId: 'late' }), { status: 409 })
  decide('dispatcher', id, 'Эксплуатация')
  assert.throws(() => post({ eventId: 'late' }), { status: 409 })
  assert.throws(() => post({ recipient: 'Эксплуатация' }), { status: 409 })
  const reassigned = post({ recipient: 'Эксплуатация', eventId: 'new' })
  assert.equal(reassigned.history.at(-1)?.recipient, 'Эксплуатация')
  getDb().prepare("UPDATE tickets SET status='done' WHERE id=?").run(id)
  assert.throws(() => post({ recipient: 'Эксплуатация', eventId: 'closed' }), { status: 409 })
})

test('addressed assistant replies preserve their model/source; tool activity stays separate', () => {
  const { id } = newChat(author)
  recordKnowledgeActivity(id, 'index_read', 'Прочитан каталог')
  append(id, 'assistant', 'Проверили каталог', null, 'agent', 'test-model', 'applicant')
  const chat = getChat(author, id)
  assert.equal(chat.author, author)
  assert.deepEqual(
    chat.messages.map((m) => [m.source, m.model, m.recipient]),
    [
      ['system', undefined, 'applicant'],
      ['agent', 'test-model', 'applicant'],
    ],
  )
  assert.deepEqual(
    knowledgeActivity(id).map((activity) => activity.note),
    ['Прочитан каталог'],
  )
  assert.throws(() => getChat('admin_child', id), { status: 404 })
})

test('при передаче от ИИ диспетчеру лента хранит его сообщение, а не основание из аудита', () => {
  setSettings({ autoDispatch: true, agentEnabled: true })
  const { id } = register()
  const job = claim()
  assert.ok(job)
  const result = {
    route: 'Уточнение',
    responder: 'dispatcher',
    reason: 'Несколько служб',
    reply: 'Уточните, какой отдел возьмёт заявку.',
    source: 'Тест',
  } as const
  applyRecommendation(job, { model: result, result, state: null, proposed: null })
  const { history } = ticketDetail(author, id)
  assert.deepEqual(addresses(history, 'dispatcher_route_wait'), [
    ['agent', 'auto', 'dispatcher', result.reply],
  ])
  assert.ok(history.find((h) => h.status === 'dispatcher_route_wait')?.note.includes(result.reason))
  assert.equal(history.filter((h) => h.speaker === 'agent').length, 1)
})

test('a recommendation awaiting dispatch is addressed once; its lifecycle marker is not a message', () => {
  setSettings({ autoDispatch: false, agentEnabled: true })
  const { id } = register()
  const job = claim()
  assert.ok(job)
  const result = {
    route: 'ИТ',
    responder: 'service',
    reason: 'Принтер',
    reply: 'Передать в ИТ',
    source: 'Тест',
  } as const
  const analysis = { model: result, result, state: null, proposed: null }
  applyRecommendation(job, analysis)
  applyRecommendation(job, analysis)
  const { history } = ticketDetail(author, id)
  assert.deepEqual(addresses(history, 'recommendation_ready'), [
    ['agent', 'auto', 'dispatcher', result.reply],
  ])
  assert.deepEqual(addresses(history, 'dispatcher_route_wait'), [[null, null, null, null]])
})
