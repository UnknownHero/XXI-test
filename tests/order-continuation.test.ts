import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentInfo } from '../src/agent-client.ts'
import { createTicket, decide, requireActor, ticketDetail } from '../src/engine/api.ts'
import { getDb } from '../src/engine/db.ts'
import { execute } from '../src/engine/jobs.ts'
import { setSettings } from '../src/engine/telemetry.ts'
import { claim } from '../src/features/processing/lease.ts'
import { assessRecommendation, ticketTurn } from '../src/features/dispatch/template-policy.ts'
import { takeOverTicket } from '../src/manual.ts'
import { operations } from '../src/server/handler.server.ts'

const author = 'admin_mhc'
const text = 'Нужны 3 шприца стандартных к пятнице'
const question = 'А почему так мало ?'
const answer = 'Больше пока не нужно'
const answers = {
  'К какой дате нужны': '2027-01-15',
  'Вид шприцев': 'стандартные',
  Количество: '3',
}
const form = {
  id: 'syringes',
  title: 'Заказ шприцев',
  description: 'Снабжение клиники',
  fields: Object.keys(answers),
  status: 'verified' as const,
  missingFields: [],
  answers,
}
const model = {
  templateId: form.id,
  responder: 'service' as const,
  route: 'Эксплуатация' as const,
  reason: 'Заказ',
  source: 'Pi',
  reply: 'Передать в службу',
}

for (const delegated of [false, true])
  test(`quantity confirmation retains verified order (dispatcher delegation: ${delegated})`, async (t) => {
    const env = {
      DB_PATH: process.env.DB_PATH,
      KNOWLEDGE_URL: process.env.KNOWLEDGE_URL,
      AGENT_KEY: process.env.AGENT_KEY,
    }
    Object.assign(process.env, {
      DB_PATH: ':memory:',
      KNOWLEDGE_URL: 'http://knowledge.test',
      AGENT_KEY: 'test',
    })
    t.after(() => {
      getDb().close()
      for (const [k, v] of Object.entries(env))
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
    })
    setSettings({ autoDispatch: true })
    const ticket = createTicket(author, 'order', 'МХЦ', text)
    getDb()
      .prepare('UPDATE tickets SET fieldState=? WHERE id=?')
      .run(JSON.stringify(form), ticket.id)
    takeOverTicket('dispatcher', ticket.id)
    const asked = decide('dispatcher', ticket.id, 'Уточнение', question)
    const result = operations.clarify.invoke(
      {
        id: ticket.id,
        text: answer,
        expectedVersion: asked.decisionVersion,
        ...(delegated ? {} : { recipient: 'agent' }),
      },
      () => requireActor(author),
    )
    if (delegated)
      await operations.delegateToAgent.invoke(
        {
          id: ticket.id,
          text: 'Продолжи оформление заказа.',
          eventId: 'delegate',
          expectedVersion: result.decisionVersion,
        },
        () => requireActor('dispatcher'),
      )
    const info = agentInfo()
    let body: Record<string, unknown> | undefined
    t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
      if (new URL(url).pathname === '/navigation') return Response.json([form])
      body = JSON.parse(String(init.body))
      return Response.json({
        ...model,
        fieldAnswers: { Количество: 99 },
        fieldErrors: {},
        needsReview: false,
        provider: 'openai-codex',
        model: info.model,
        thinking: info.thinking,
      })
    })
    const job = claim()
    assert.ok(job)
    await execute(job)
    if (info.mode !== 'fixture') {
      assert.equal(body?.lastQuestion, question)
      assert.equal(
        body?.dispatcherInstruction,
        delegated ? 'Продолжи оформление заказа.' : undefined,
      )
    }
    const done = ticketDetail(author, ticket.id)
    assert.equal(done.phase, 'delivery_wait')
    assert.equal(done.route, 'Эксплуатация')
    assert.deepEqual(done.template?.answers, answers)
  })

test('no additional quantity never supplies a missing number, cancels an order or clears an escalation', () => {
  const check = (
    latest: string,
    prompt: string,
    prior = form,
    suggestion = model as import('../src/domain/dispatch.ts').ModelRecommendation,
  ) =>
    assessRecommendation(
      ticketTurn(text + '\nУточнение: ' + latest, text, latest, prior, prompt),
      suggestion,
      { cards: [form], selectedId: form.id },
    )
  const incomplete = { ...form, answers: { ...answers, Количество: '' } }
  assert.equal(check(answer, question, incomplete).result.responder, 'applicant')
  assert.equal(
    check(answer, 'Трёх шприцев достаточно или нужно больше?').result.route,
    'Эксплуатация',
  )
  assert.equal(check('-2', question).result.responder, 'applicant')
  assert.equal(check('4', question).state?.answers?.Количество, '4')
  assert.equal(check('3 шприца, есть угроза заражения', question).result.responder, 'dispatcher')
  for (const latest of [
    'Вместо шприцев нужны перчатки к пятнице',
    'Больше пока не нужно. Прорвало трубу',
    'Заказ отмените',
  ])
    assert.equal(check(latest, question).result.responder, 'dispatcher')
  assert.equal(check(answer, 'В какой кабинет доставить?').result.responder, 'dispatcher')
  assert.equal(
    check(answer, question, form, {
      ...model,
      route: 'Уточнение',
      responder: 'dispatcher',
      reply: 'Нужно согласование.',
    }).result.responder,
    'dispatcher',
  )
})
