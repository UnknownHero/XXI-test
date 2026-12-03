import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assessRecommendation, ticketTurn } from '../src/features/dispatch/template-policy.ts'
import { nextStep, readRecipient, type ModelRecommendation } from '../src/domain/dispatch.ts'

const model: ModelRecommendation = {
  source: 'Тестовая модель',
  route: 'ИТ',
  responder: 'service',
  reply: 'Предлагаю передать в ИТ.',
  reason: 'Неисправность принтера.',
}

test('Адресат предложения определяет допустимое действие при ручной и автоматической маршрутизации', () => {
  const question = {
    ...model,
    route: 'Уточнение',
    responder: 'applicant',
    reply: 'В каком кабинете?',
  } as const
  assert.deepEqual(nextStep(question, true), { kind: 'ask', question: question.reply })
  assert.deepEqual(nextStep(question, false), { kind: 'review', subject: 'question' })
  assert.deepEqual(nextStep(model, true), { kind: 'deliver', service: 'ИТ', note: model.reason })
  assert.deepEqual(nextStep(model, false), { kind: 'review', subject: 'route' })
  assert.deepEqual(nextStep({ ...model, responder: 'dispatcher' }, true), {
    kind: 'review',
    subject: 'route',
  })
  assert.equal(readRecipient('Уточнение', 'service'), undefined)
  assert.equal(readRecipient('ИТ', 'applicant'), undefined)
  assert.equal(readRecipient('Снабжение', 'dispatcher'), undefined)
})

test('Уточнение в пользовательском тексте сохраняет исходные границы сообщения', () => {
  const original = 'Нужны ножницы\nУточнение: на замену'
  assert.equal(ticketTurn(original, original, null, null).latest, original)
  const answer = 'Количество: 2\nУточнение: хирургические'
  const updated = ticketTurn(original + '\nУточнение: ' + answer, original, answer, null)
  assert.equal(updated.latest, answer)
  assert.equal(updated.earlier, original)
  assert.equal(updated.original, original)
})

test('Заявка на новый расходник уточняется до назначения и сохраняет предварительно заполненные поля', () => {
  const firstText = 'Нужны ножницы'
  const first = assessRecommendation(ticketTurn(firstText, firstText, null, null), model)
  assert.ok(first.proposed)
  assert.equal(first.result.responder, 'applicant')
  assert.ok(first.state)
  assert.equal(first.state.status, 'proposed')
  const answer =
    'Вид или характеристики: хирургические\nКоличество: 3\nК какой дате нужны: 2030-10-25'
  const completed = assessRecommendation(
    ticketTurn(firstText + '\nУточнение: ' + answer, firstText, answer, first.state),
    model,
  )
  assert.equal(completed.proposed, null)
  assert.equal(completed.state?.answers?.['Количество'], '3')
  assert.equal(completed.result.responder, 'service')
  assert.equal(completed.result.route, 'Эксплуатация')
})

test('Решение и два перехода истории коммитятся вместе; устаревшее повторное решение отвергается', async () => {
  const { getDb } = await import('../src/engine/db.ts')
  const { createTicket, decide, ticketDetail } = await import('../src/engine/api.ts')
  const old = process.env.DB_PATH
  process.env.DB_PATH = ':memory:'
  try {
    const received = createTicket('admin_mhc', 'decision', 'МХЦ', 'Принтер не отвечает')
    const db = getDb()
    db.prepare("UPDATE tickets SET status='review', phase='dispatcher_route_wait' WHERE id=?").run(
      received.id,
    )
    db.exec(`CREATE TRIGGER reject_delivery_wait BEFORE INSERT ON ticket_history
      WHEN NEW.status='delivery_wait' BEGIN SELECT RAISE(ABORT, 'Сбой записи последнего шага'); END;`)
    assert.throws(() => decide('dispatcher', received.id, 'ИТ'), /последнего шага/u)
    const unchanged = ticketDetail('dispatcher', received.id)
    assert.equal(unchanged.status, 'review')
    assert.equal(db.prepare('SELECT count(*) AS n FROM delivery_outbox').get()?.n, 0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM dispatch_decisions').get()?.n, 0)
    assert.ok(unchanged.history.every((event) => event.status !== 'route_confirmed'))
    db.exec('DROP TRIGGER reject_delivery_wait')
    const decided = decide('dispatcher', received.id, 'ИТ')
    assert.equal(decided.phase, 'delivery_wait')
    assert.throws(() => decide('dispatcher', received.id, 'Эксплуатация'), /уже обработана/u)
    const actual = ticketDetail('dispatcher', received.id)
    assert.equal(actual.route, 'ИТ')
    assert.equal(actual.history.filter((event) => event.status === 'route_confirmed').length, 1)
  } finally {
    if (old === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = old
  }
})
