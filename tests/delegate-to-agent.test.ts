import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { createTicket, ticketDetail } from '../src/engine/api.ts'
import { getDb } from '../src/engine/db.ts'
import { execute } from '../src/engine/jobs.ts'
import { agentInfo } from '../src/agent-client.ts'
import { EngineError } from '../src/engine/errors.ts'
import { setSettings } from '../src/engine/telemetry.ts'
import { requireActor } from '../src/features/access/accounts.ts'
import { claim, withLease } from '../src/features/processing/lease.ts'
import { takeOverTicket } from '../src/manual.ts'
import { operations } from '../src/server/handler.server.ts'

const previousDbPath = process.env.DB_PATH
beforeEach(() => {
  process.env.DB_PATH = ':memory:'
})
afterEach(() => {
  getDb().close()
  if (previousDbPath === undefined) delete process.env.DB_PATH
  else process.env.DB_PATH = previousDbPath
})

const author = 'admin_mhc'
const dispatcher = () => requireActor('dispatcher')
const register = () => createTicket(author, 'intake', 'МХЦ', 'Принтер не отвечает')
const detail = (id: string) => ticketDetail('dispatcher', id)
const payload = (ticket: { id: string; decisionVersion: number }) => ({
  id: ticket.id,
  text: 'Проверь описание и предложи маршрут.',
  eventId: 'delegation-1',
  expectedVersion: ticket.decisionVersion,
})
const delegate = async (input: unknown, actor: string | null = 'dispatcher') =>
  operations.delegateToAgent.invoke(input, () => (actor === null ? null : requireActor(actor)))
const status = (code: number) => (error: unknown) =>
  error instanceof EngineError && error.status === code

test('delegation requires a ticket, text, event key, current version and a dispatcher', async () => {
  const ready = takeOverTicket('dispatcher', register().id)
  const input = payload(ready)
  for (const invalid of [
    { id: ' ' },
    { text: '\0' },
    { text: 'a'.repeat(4001) },
    { eventId: '' },
    { expectedVersion: undefined },
    { expectedVersion: -1 },
  ]) {
    await assert.rejects(delegate({ ...input, ...invalid }), status(400))
  }
  await assert.rejects(delegate(input, null), status(401))
  for (const actor of [author, 'it']) await assert.rejects(delegate(input, actor), status(403))
  await assert.rejects(
    delegate({ ...input, expectedVersion: ready.decisionVersion + 1 }),
    status(409),
  )
  assert.deepEqual(detail(ready.id), ready)
})

test('delegation cannot reopen a ticket queued for delivery', async () => {
  const ready = takeOverTicket('dispatcher', register().id)
  const queued = operations.decide.invoke(
    { id: ready.id, route: 'ИТ', expectedVersion: ready.decisionVersion },
    dispatcher,
  )
  await assert.rejects(delegate(payload(queued)), status(409))
  assert.deepEqual(detail(queued.id), queued)
})

test('delivery progress, attempts and outbox independently block delegation', async () => {
  const { id } = register()
  const db = getDb()
  for (const stage of ['registered', 'delivered', 'in_progress', 'done']) {
    db.prepare('UPDATE tickets SET status=? WHERE id=?').run(stage, id)
    await assert.rejects(delegate(payload(detail(id))), status(409))
  }
  db.prepare("UPDATE tickets SET status='review',attempts=1 WHERE id=?").run(id)
  await assert.rejects(delegate(payload(detail(id))), status(409))
  db.prepare('UPDATE tickets SET attempts=0 WHERE id=?').run(id)
  db.prepare('INSERT INTO delivery_outbox(ticket_id,acknowledged) VALUES(?,1)').run(id)
  await assert.rejects(delegate(payload(detail(id))), status(409))
  assert.ok(detail(id).history.every((h) => h.status !== 'agent_delegated'))
})

test('delegating a requested question resets only the analysis state, atomically', async () => {
  const ready = takeOverTicket('dispatcher', register().id)
  const question = operations.decide.invoke(
    {
      id: ready.id,
      expectedVersion: ready.decisionVersion,
      route: 'Уточнение',
      note: 'Где принтер?',
    },
    dispatcher,
  )
  const db = getDb()
  db.prepare(
    "UPDATE tickets SET requestedService='ИТ', analysisAttempts=4, dueAt=42,lastError='error',leaseToken='old',leaseUntil=99 WHERE id=?",
  ).run(ready.id)
  const input = payload(question)
  db.exec(
    `CREATE TRIGGER reject_wait BEFORE INSERT ON ticket_history WHEN NEW.status='reanalysis_wait' BEGIN SELECT RAISE(ABORT,'wait failed'); END`,
  )
  await assert.rejects(delegate(input), /wait failed/)
  assert.equal(detail(ready.id).status, 'requested_info')
  assert.ok(detail(ready.id).history.every((h) => h.status !== 'agent_delegated'))
  db.exec('DROP TRIGGER reject_wait')
  const result = await delegate(input)
  assert.equal(result.requestedService, 'ИТ')
  assert.equal(result.history.filter((h) => h.status === 'question_sent').length, 1)
  assert.deepEqual(
    [result.currentQuestion, result.reply, result.suggestion, result.route, result.lastError],
    [null, null, null, null, null],
  )
  assert.deepEqual(
    Object.values(
      db
        .prepare('SELECT analysisAttempts,dueAt,leaseToken,leaseUntil FROM tickets WHERE id=?')
        .get(ready.id)!,
    ),
    [0, 0, null, 0],
  )
})

test('delegation records one addressed instruction and replay leaves the new worker lease intact', async () => {
  const ticket = register()
  const stale = claim()
  assert.equal(stale?.id, ticket.id)
  const ready = takeOverTicket('dispatcher', ticket.id)
  const input = payload(ready)
  await delegate(input)
  const delegated = detail(ticket.id)
  assert.equal(delegated.status, 'registered')
  assert.equal(delegated.manual, false)
  assert.ok(delegated.decisionVersion > ready.decisionVersion)
  assert.deepEqual(
    delegated.history.filter((h) => h.text === input.text).map((h) => [h.speaker, h.recipient]),
    [['dispatcher', 'agent']],
  )
  const job = claim()
  assert.equal(job?.id, ticket.id)
  assert.equal(job.text, ticket.text)
  assert.equal(delegated.dispatcherClaimed, false)
  await assert.rejects(delegate({ ...payload(delegated), eventId: 'running' }), status(409))
  await assert.rejects(
    delegate({ ...input, expectedVersion: delegated.decisionVersion }),
    status(409),
  )
  const running = detail(ticket.id)
  await delegate(input)
  await assert.rejects(delegate({ ...input, text: 'Другая инструкция' }), status(409))
  assert.deepEqual(detail(ticket.id), running)
  assert.ok(stale)
  withLease(stale, () => assert.fail('superseded analysis still owns the ticket'))
  let owns = false
  withLease(job, () => {
    owns = true
  })
  assert.ok(owns)
})

test('paused analysis is not claimed until the agent resumes', async () => {
  const ready = takeOverTicket('dispatcher', register().id)
  setSettings({ agentEnabled: false })
  await delegate(payload(ready))
  assert.equal(claim(), null)
  setSettings({ agentEnabled: true })
  assert.equal(claim()?.id, ready.id)
})

for (const explicit of [true, false])
  test(`manual author clarification, explicit AI: ${explicit}`, () => {
    const ticket = register()
    getDb()
      .prepare(
        "UPDATE tickets SET manual=1,dispatcherClaimed=1,status='requested_info', phase='author_wait', currentQuestion=? WHERE id=?",
      )
      .run('Где принтер?', ticket.id)
    const question = detail(ticket.id)
    const input = {
      id: ticket.id,
      text: 'Кабинет 17',
      expectedVersion: question.decisionVersion,
      ...(explicit && { recipient: 'agent' }),
    }
    for (const actor of ['dispatcher', 'it', 'admin_child'])
      assert.throws(
        () => operations.clarify.invoke(input, () => requireActor(actor)),
        (error) => status(403)(error) || status(404)(error),
      )
    assert.throws(
      () =>
        operations.clarify.invoke({ ...input, expectedVersion: question.decisionVersion - 1 }, () =>
          requireActor(author),
        ),
      status(409),
    )
    const answer = operations.clarify.invoke(input, () => requireActor(author))
    assert.equal(answer.status, explicit ? 'registered' : 'review')
    assert.equal(answer.manual, !explicit)
    assert.equal(answer.dispatcherClaimed, !explicit)
    const replies = answer.history.filter((h) => h.status === 'author_replied')
    assert.deepEqual(
      replies.map((h) => [h.speaker, h.recipient, h.text]),
      [['applicant', explicit ? 'agent' : 'dispatcher', 'Кабинет 17']],
    )
  })

for (const autoDispatch of [true, false])
  test(`unclaimed manual E06 reaches normal dispatch policy: ${autoDispatch}`, async (t) => {
    // Five unrelated tickets precede E06. None should acquire analysis work.
    for (let n = 1; n < 6; n++)
      takeOverTicket(author, createTicket(author, 'before-' + n, 'МХЦ', 'До передачи').id)
    const ready = takeOverTicket(author, register().id)
    assert.equal(ready.number, 'E06')
    assert.equal(ready.manual, true)
    assert.equal(ready.dispatcherClaimed, false)
    const input = payload(ready)
    const text = autoDispatch ? input.text : ''
    setSettings({ autoDispatch })
    const delegated = await delegate({ ...input, text: ' ' + text + ' ' })
    assert.equal(delegated.number, ready.number)
    assert.equal(delegated.originalText, ready.originalText)
    const event = delegated.history.find((h) => h.status === 'agent_delegated')
    assert.deepEqual(
      [event?.text, event?.senderId, event?.recipient],
      [text, 'dispatcher', 'agent'],
    )
    assert.equal(getDb().prepare('SELECT count(*) n FROM delivery_outbox').get()?.n, 0)
    const job = claim()
    assert.ok(job)
    let calls = 0
    let body: Record<string, unknown> = {}
    const oldKey = process.env.AGENT_KEY
    process.env.AGENT_KEY = 'isolated-test'
    const info = agentInfo()
    t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
      calls++
      body = JSON.parse(String(init.body))
      return Response.json({
        provider: 'openai-codex',
        model: info.model,
        thinking: info.thinking,
        route: 'ИТ',
        responder: 'service',
        needsReview: false,
        reason: 'Неисправность',
        reply: 'Передать в ИТ.',
      })
    })
    try {
      await execute(job)
      await execute(job)
    } finally {
      if (oldKey === undefined) delete process.env.AGENT_KEY
      else process.env.AGENT_KEY = oldKey
    }
    if (info.mode !== 'fixture') {
      assert.equal(calls, 1)
      assert.equal(body.text, ready.text)
      assert.equal(body.dispatcherInstruction, text || undefined)
    }
    const result = detail(job.id)
    assert.equal(result.status, autoDispatch ? 'queued' : 'review')
    assert.equal(result.history.filter((h) => h.status === 'recommendation_ready').length, 1)
    assert.deepEqual(await delegate({ ...input, text }), result)
  })
