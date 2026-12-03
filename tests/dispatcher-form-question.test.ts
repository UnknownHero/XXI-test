import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { createTicket, ticketDetail } from '../src/engine/api.ts'
import { getDb } from '../src/engine/db.ts'
import { EngineError } from '../src/engine/errors.ts'
import { requireActor } from '../src/features/access/accounts.ts'
import { forms } from '../src/infrastructure/sqlite/repositories/forms.ts'
import { takeOverTicket } from '../src/manual.ts'
import { operations } from '../src/server/handler.server.ts'
import { hydratedTicketDetail } from '../src/typed-details.ts'

const prev = { DB_PATH: process.env.DB_PATH, KNOWLEDGE_URL: process.env.KNOWLEDGE_URL }
const originalFetch = globalThis.fetch
const card = {
  id: 'paper',
  title: 'Бумага',
  description: 'Заказ',
  fields: ['Количество'],
  fieldSpecs: [{ label: 'Количество', type: 'number', min: 1 }],
  version: 3,
  status: 'verified',
}
let reads = 0
beforeEach(() => {
  process.env.DB_PATH = ':memory:'
  process.env.KNOWLEDGE_URL = 'http://knowledge.invalid'
  reads = 0
  globalThis.fetch = async (url) => {
    assert.equal(String(url), 'http://knowledge.invalid/navigation')
    reads++
    return Response.json([card])
  }
})
afterEach(() => {
  getDb().close()
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  globalThis.fetch = originalFetch
})
const author = 'admin_mhc'
const dispatcher = () => requireActor('dispatcher')
const register = () => createTicket(author, 'event', 'МХЦ', 'Нужна бумага')
const input = (t: { id: string; decisionVersion: number }) => ({
  id: t.id,
  templateId: card.id,
  templateVersion: card.version,
  expectedVersion: t.decisionVersion,
})
const ask = async (p: unknown, actor = dispatcher) => operations.askWithForm.invoke(p, actor)
const status = (n: number) => (e: unknown) => e instanceof EngineError && e.status === n

test('publishes metadata only; freezes one addressed manual question and never reuses it', async () => {
  assert.deepEqual(await operations.replyFormTemplates.invoke({}, dispatcher), [
    { id: card.id, title: card.title, version: 3 },
  ])
  const { id } = register()
  // Human review of an agent recommendation need not have been claimed manually.
  getDb()
    .prepare("UPDATE tickets SET status='review',phase='dispatcher_route_wait' WHERE id=?")
    .run(id)
  const ready = ticketDetail('dispatcher', id)
  assert.equal(ready.manual, false)
  const question = await ask(input(ready))
  assert.equal(question.manual, true)
  const revision = forms.questionRevision(ready.id)
  assert.ok(revision > 0)
  assert.deepEqual(question.template, {
    ...card,
    assignedQuestion: revision,
    answers: {},
    missingFields: card.fields,
  })
  assert.deepEqual(
    question.history
      .filter((h) => h.status === 'question_sent')
      .map((h) => [h.speaker, h.senderId, h.recipient, h.text]),
    [['dispatcher', 'dispatcher', 'applicant', `Заполните форму «${card.title}»`]],
  )
  assert.equal(question.phase, 'author_wait')
  assert.equal(getDb().prepare('SELECT count(*) AS n FROM delivery_outbox').get()?.n, 0)
  const before = reads
  await assert.rejects(ask(input(ready)), status(409))
  globalThis.fetch = async () => {
    reads++
    throw new Error('offline')
  }
  assert.deepEqual((await hydratedTicketDetail(author, ready.id)).template, question.template)
  const review = operations.clarify.invoke(
    { id: ready.id, expectedVersion: question.decisionVersion, text: '10' },
    () => requireActor(author),
  )
  assert.equal(review.phase, 'manual_review')
  assert.equal(review.template, null)
  const text = operations.decide.invoke(
    { id: ready.id, expectedVersion: review.decisionVersion, route: 'Уточнение', note: 'Куда?' },
    dispatcher,
  )
  assert.equal(text.template, null)
  assert.equal((await hydratedTicketDetail(author, ready.id)).template, null)
  assert.equal(reads, before)
})

test('authorization, input, ticket and version checks precede navigation; only concrete publication accepted', async () => {
  const ticket = register()
  await assert.rejects(ask(input(ticket)), status(409))
  const ready = takeOverTicket('dispatcher', ticket.id)
  for (const name of [author, 'it']) {
    const actor = () => requireActor(name)
    assert.throws(() => operations.replyFormTemplates.invoke({}, actor), status(403))
    await assert.rejects(ask(input(ready), actor), status(403))
  }
  for (const extra of [{ note: 'Куда?' }, { fields: ['extra'] }, { expectedVersion: undefined }])
    await assert.rejects(ask({ ...input(ready), ...extra }), status(400))
  await assert.rejects(ask(input(ticket)), status(409))
  assert.equal(reads, 0)
  for (const extra of [{ templateVersion: 2 }, { templateId: 'other' }])
    await assert.rejects(ask({ ...input(ready), ...extra }), status(409))
  assert.deepEqual(ticketDetail('dispatcher', ticket.id), ready)
})

test('legacy dispatcher questions never inherit an inferred form, even with cached answers', async () => {
  const { id } = register()
  const db = getDb()
  db.prepare("UPDATE tickets SET status='requested_info', manual=1, fieldState=? WHERE id=?").run(
    JSON.stringify({ ...card, answers: { Количество: '10' }, missingFields: [] }),
    id,
  )
  db.prepare(
    `INSERT INTO ticket_history(ticketId,at,status,note) VALUES(?,?,'requested_info',?)`,
  ).run(id, new Date().toISOString(), 'Диспетчер запросил(а) уточнение. Где?')
  assert.equal(ticketDetail(author, id).template, null)
  assert.equal((await hydratedTicketDetail(author, id)).template, null)
  assert.equal(reads, 0)
})

test('a decision during navigation wins; failed attachment rolls back the entire decision', async () => {
  const ready = takeOverTicket('dispatcher', register().id)
  const db = getDb()
  db.exec(
    `CREATE TRIGGER reject_form BEFORE UPDATE OF fieldState ON tickets BEGIN SELECT RAISE(ABORT,'form failed'); END`,
  )
  await assert.rejects(ask(input(ready)), /form failed/)
  assert.deepEqual(ticketDetail('dispatcher', ready.id), ready)
  db.exec('DROP TRIGGER reject_form')
  globalThis.fetch = async () => {
    operations.decide.invoke(
      { id: ready.id, expectedVersion: ready.decisionVersion, route: 'Уточнение', note: 'Где?' },
      dispatcher,
    )
    return Response.json([card])
  }
  await assert.rejects(ask(input(ready)), status(409))
  const result = ticketDetail(author, ready.id)
  assert.equal(result.currentQuestion, 'Где?')
  assert.equal(result.template, null)
  assert.equal(result.history.filter((h) => h.status === 'question_sent').length, 1)
})
