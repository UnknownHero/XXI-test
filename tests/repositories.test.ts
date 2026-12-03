import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registrations } from '../src/infrastructure/sqlite/repositories/registration.ts'
import { dispatch } from '../src/infrastructure/sqlite/repositories/dispatch.ts'
import { getDb, transaction } from '../src/infrastructure/sqlite/connection.ts'
import { pendingTask } from '../src/infrastructure/sqlite/outbox.ts'

test('Контракт репозиториев: событие и аудит не могут зафиксироваться частично', (t) => {
  const prior = process.env.DB_PATH
  process.env.DB_PATH = ':memory:'
  const db = getDb()
  t.after(() => {
    db.close()
    if (prior === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = prior
  })
  const event = { clinic: 'МХЦ', eventId: 'outside-17', text: 'Исходный текст' }
  assert.throws(() => registrations.add(event, 'admin_mhc'), /транзакц/)
  assert.throws(
    () =>
      transaction(() => {
        registrations.add(event, 'admin_mhc')
        throw Error('отмена')
      }),
    /отмена/,
  )
  assert.equal(registrations.findEvent(event.clinic, event.eventId), null)
  const { id, number } = transaction(() => registrations.add(event, 'admin_mhc'))
  assert.deepEqual(registrations.findEvent(event.clinic, event.eventId), {
    id,
    number,
    originalText: event.text,
  })
  assert.equal(registrations.findEvent('Детская', event.eventId), null)
  transaction(() =>
    dispatch.saveRecommendation(id, {
      result: {
        route: 'ИТ',
        responder: 'service',
        source: 'тест',
        reply: 'В ИТ',
        reason: 'Принтер',
      },
      state: null,
    }),
  )
  const decision = { kind: 'deliver', service: 'ИТ', note: 'Проверено' } as const
  assert.throws(() => dispatch.recordDecision(id, decision, 'dispatcher', 1), /транзакц/)
  db.exec(
    "CREATE TEMP TRIGGER refused BEFORE INSERT ON delivery_outbox BEGIN SELECT RAISE(ABORT,'отказ поручения'); END",
  )
  assert.throws(
    () => transaction(() => dispatch.recordDecision(id, decision, 'dispatcher', 1)),
    /отказ поручения/,
  )
  assert.equal(db.prepare('SELECT count(*) AS n FROM dispatch_decisions').get()?.n, 0)
  assert.equal(db.prepare('SELECT status FROM tickets').get()?.status, 'review')
  db.exec('DROP TRIGGER refused')
  transaction(() => dispatch.recordDecision(id, decision, 'dispatcher', 1))
  assert.deepEqual(pendingTask(id), {
    ticket_id: id,
    clinic: event.clinic,
    text: event.text,
    route: 'ИТ',
  })
})
