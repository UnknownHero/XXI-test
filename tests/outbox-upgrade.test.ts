import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openDatabase } from '../src/infrastructure/sqlite/open.ts'
import { ticketLedger } from '../src/infrastructure/sqlite/migrations/001-ticket-ledger.ts'
import { workflowSupport } from '../src/infrastructure/sqlite/migrations/002-workflow-support.ts'
import { integrationKeys } from '../src/infrastructure/sqlite/migrations/003-integration-keys.ts'
import { migrate, schemaVersion } from '../src/infrastructure/sqlite/migrate.ts'

test('v3 → текущая: прежние ключи, ожидающее поручение и подтверждённая задача без вымышленного содержимого', (t) => {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  ticketLedger(db)
  workflowSupport(db)
  integrationKeys(db)
  db.exec('PRAGMA user_version=3')
  const insert =
    db.prepare(`INSERT INTO tickets(id,eventId,clinic,author,originalText,text,status,route,createdAt,updatedAt)
    VALUES(?,?,'МХЦ','admin_mhc','Принтер',?,?,'ИТ','old','old')`)
  insert.run('old-uuid', 'external-01', 'Принтер уже заменили', 'done')
  insert.run('pending-uuid', 'external-02', 'Принтер горит красным', 'queued')
  db.exec("INSERT INTO inbox_entries(seq,ticket_id) VALUES(51,'old-uuid'),(52,'pending-uuid')")
  for (let i = 0; i < 2; i++) {
    migrate(db)
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, schemaVersion)
    const rows = db
      .prepare(
        'SELECT ticket_id,text,acknowledged,acknowledged_at FROM delivery_outbox ORDER BY ticket_id',
      )
      .all()
    assert.deepEqual(
      rows.map((r) => [r.ticket_id, r.text, r.acknowledged, r.acknowledged_at]),
      [
        ['old-uuid', null, 1, null],
        ['pending-uuid', 'Принтер горит красным', 0, null],
      ],
    )
    assert.equal(
      db.prepare("SELECT seq FROM inbox_entries WHERE ticket_id='old-uuid'").get()?.seq,
      51,
    )
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  }
})
