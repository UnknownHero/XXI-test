import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTicket, ticketDetail } from '../src/engine/api.ts'
import { getDb } from '../src/engine/db.ts'
import { setSettings } from '../src/engine/telemetry.ts'
import { applyRecommendation } from '../src/features/dispatch/apply-recommendation.ts'
import { claim } from '../src/features/processing/lease.ts'

test('automatic assignment records the notification in the service thread, not in the delivery payload', () => {
  const previous = process.env.DB_PATH
  process.env.DB_PATH = ':memory:'
  const db = getDb()
  try {
    setSettings({ autoDispatch: true, agentEnabled: true })
    const text = 'Принтер не печатает'
    const { id } = createTicket('admin_mhc', 'auto-route', 'МХЦ', text)
    const job = claim()
    assert.ok(job)
    const result = {
      responder: 'service',
      route: 'ИТ',
      reply: 'Предлагаю направить обращение в ИТ.',
      reason: 'Неисправность печатающего устройства.',
      source: 'Тест',
    } as const
    const analysis = { model: result, result, state: null, proposed: null }
    applyRecommendation(job, analysis)
    db.prepare('UPDATE tickets SET text=? WHERE id=?').run('Позднее изменение', id)
    applyRecommendation(job, analysis)

    const { history } = ticketDetail('dispatcher', id)
    const messages = history.filter((h) => h.speaker === 'agent' && h.text)
    assert.deepEqual(
      messages.map((h) => [h.status, h.senderId, h.recipient, h.text]),
      [['route_confirmed', 'auto', result.route, result.reply]],
    )
    assert.ok(
      history.find((h) => h.status === 'recommendation_ready')?.note.includes(result.reason),
    )
    assert.equal(history.filter((h) => h.status === 'delivery_wait').length, 1)
    assert.deepEqual(
      db
        .prepare('SELECT note FROM dispatch_decisions WHERE ticket_id=?')
        .all(id)
        .map((r) => r.note),
      [result.reason],
    )
    const tasks = db
      .prepare('SELECT clinic, text, route, acknowledged FROM delivery_outbox WHERE ticket_id=?')
      .all(id)
    assert.deepEqual(
      tasks.map((r) => ({ ...r })),
      [{ clinic: 'МХЦ', text, route: 'ИТ', acknowledged: 0 }],
    )
  } finally {
    db.close()
    if (previous === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = previous
  }
})
