import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { getDb, openDatabase } from '../src/infrastructure/sqlite/connection.ts'
import { openQueueStore } from '../src/infrastructure/sqlite/receiver.ts'
import { createQueueServer } from '../src/features/delivery/receiver/http.ts'
import { claim, execute } from '../src/engine/jobs.ts'
import {
  createTicket,
  decide,
  retryAfterReconciliation,
  retryDelivery,
  ticketDetail,
} from '../src/engine/api.ts'
import { getRequestReceipt } from '../src/infrastructure/sqlite/receipts.ts'
import { takeOverTicket } from '../src/manual.ts'
import { EngineError } from '../src/engine/errors.ts'
import { requireActor } from '../src/features/access/accounts.ts'
import { operations } from '../src/server/handler.server.ts'

async function isolated(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'clinic-outbox-'))
  const previous = {
    DB_PATH: process.env.DB_PATH,
    QUEUE_URL: process.env.QUEUE_URL,
    QUEUE_KEY: process.env.QUEUE_KEY,
  }
  process.env.DB_PATH = join(dir, 'desk.sqlite')
  const db = getDb(),
    destination = openDatabase(join(dir, 'receiver.sqlite'))
  const store = openQueueStore(destination),
    server = createQueueServer(store, 'valid-key')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  process.env.QUEUE_URL = 'http://127.0.0.1:' + address.port
  process.env.QUEUE_KEY = 'valid-key'
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    destination.close()
    db.close()
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(dir, { recursive: true, force: true })
  })
  const ticket = createTicket('admin_mhc', 'event', 'МХЦ', 'Принтер')
  takeOverTicket('dispatcher', ticket.id)
  decide('dispatcher', ticket.id, 'ИТ')
  return { db, store, ticket }
}

test('После потери аренды запоздалый ACK не записывается; новый worker повторяет неизменный снимок', async (t) => {
  const { db, store, ticket } = await isolated(t)
  const old = claim()!
  db.prepare('UPDATE tickets SET text=?,leaseUntil=0 WHERE id=?').run(
    'Позднее дополнение в карточке',
    ticket.id,
  )
  const current = claim()!
  assert.notEqual(old.leaseToken, current.leaseToken)
  await execute(old)
  assert.equal(store.list().length, 1)
  assert.equal(store.list()[0].text, 'Принтер')
  assert.equal(getRequestReceipt('admin_mhc', ticket.number).deliveryStatus, 'pending')
  assert.equal(db.prepare('SELECT leaseToken FROM tickets').get()?.leaseToken, current.leaseToken)
  await execute(current)
  assert.equal(getRequestReceipt('admin_mhc', ticket.number).deliveryStatus, 'delivered')
  assert.equal(store.list().length, 1)
  assert.equal(claim(), null)
})

test('401 блокирует автоматические попытки; адресное возобновление после исправления не создаёт дубликат', async (t) => {
  const { store, ticket } = await isolated(t)
  process.env.QUEUE_KEY = 'wrong-key'
  await execute(claim()!)
  const blocked = ticketDetail('dispatcher', ticket.id)
  assert.equal(blocked.phase, 'delivery_blocked')
  assert.match(blocked.lastError!, /401/)
  assert.equal(retryDelivery('dispatcher'), 0)
  assert.equal(claim(), null)
  assert.equal(store.list().length, 0)
  assert.throws(() => retryAfterReconciliation('admin_mhc', ticket.id, blocked.attempts))
  process.env.QUEUE_KEY = 'valid-key'
  retryAfterReconciliation('dispatcher', ticket.id, blocked.attempts)
  await execute(claim()!)
  assert.equal(store.list().length, 1)
  assert.ok(getRequestReceipt('admin_mhc', ticket.number).acknowledgedAt)
})

test('Сбой истории после ACK откатывает локальное подтверждение, но не запись у получателя', async (t) => {
  const { db, store, ticket } = await isolated(t)
  db.exec(`CREATE TEMP TRIGGER fail_ack_history BEFORE INSERT ON ticket_history
    WHEN NEW.status='delivered' BEGIN SELECT RAISE(ABORT, 'disk write failed'); END`)
  await execute(claim()!)
  assert.equal(store.list().length, 1)
  assert.equal(getRequestReceipt('admin_mhc', ticket.number).deliveryStatus, 'pending')
  assert.equal(ticketDetail('dispatcher', ticket.id).phase, 'delivery_retry')
  db.exec('DROP TRIGGER fail_ack_history')
  retryDelivery('dispatcher')
  await execute(claim()!)
  assert.ok(getRequestReceipt('admin_mhc', ticket.number).acknowledgedAt)
  assert.equal(store.list().length, 1)
})

test('Устаревший выбор «Диспетчер (я)» не отменяет назначение из другой вкладки', async (t) => {
  const { db, ticket } = await isolated(t)
  const assigned = ticketDetail('dispatcher', ticket.id)
  const frozen = () => db.prepare('SELECT * FROM delivery_outbox WHERE ticket_id=?').get(ticket.id)
  const task = frozen()
  assert.ok(task)
  assert.ok(ticket.decisionVersion < assigned.decisionVersion)
  assert.throws(
    () =>
      operations.manual.invoke({ id: ticket.id, expectedVersion: ticket.decisionVersion }, () =>
        requireActor('dispatcher'),
      ),
    (error) => error instanceof EngineError && error.status === 409,
  )
  assert.deepEqual(ticketDetail('dispatcher', ticket.id), assigned)
  assert.deepEqual(frozen(), task)
})

test('Отзыв назначения до первой попытки убирает только неотправленное поручение', async (t) => {
  const { db, store, ticket } = await isolated(t)
  takeOverTicket('dispatcher', ticket.id)
  assert.equal(db.prepare('SELECT count(*) AS n FROM delivery_outbox').get()?.n, 0)
  decide('dispatcher', ticket.id, 'Эксплуатация', 'Устройство обслуживает эксплуатация')
  await execute(claim()!)
  assert.deepEqual(
    store.list().map((r) => r.route),
    ['Эксплуатация'],
  )
  assert.equal(db.prepare('SELECT count(*) AS n FROM dispatch_decisions').get()?.n, 2)
})
