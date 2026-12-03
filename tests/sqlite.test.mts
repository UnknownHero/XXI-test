import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { clinics } from '../src/domain/clinics.ts'
import { openDatabase } from '../src/infrastructure/sqlite/connection.ts'
import { migrate, schemaVersion } from '../src/infrastructure/sqlite/migrate.ts'

const execute = promisify(execFile)
const pendingReport = readFileSync(new URL('../report.sql', import.meta.url), 'utf8')

test('a pre-Pi ledger preserves the original rows, receipt and history on upgrade and reopen', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'xxi-legacy-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'legacy.sqlite')
  const legacy = new DatabaseSync(file)
  legacy.exec(`
    CREATE TABLE tickets (
      id TEXT PRIMARY KEY, eventId TEXT NOT NULL, clinic TEXT NOT NULL, author TEXT NOT NULL,
      originalText TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL,
      suggestion TEXT, reply TEXT, route TEXT, attempts INTEGER NOT NULL DEFAULT 0, lastError TEXT,
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, dueAt INTEGER NOT NULL DEFAULT 0,
      leaseUntil INTEGER NOT NULL DEFAULT 0, leaseToken TEXT, UNIQUE(clinic, eventId)
    );
    CREATE TABLE ticket_history (
      sequence INTEGER PRIMARY KEY, ticketId TEXT NOT NULL, at TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL
    );
    INSERT INTO tickets(id,eventId,clinic,author,originalText,text,status,suggestion,createdAt,updatedAt)
      VALUES ('old-uuid','external-printer','МХЦ','admin_mhc','Принтер','Принтер с уточнением','review','ИТ',
              '2025-01-02T03:04:05Z','2025-01-02T03:05:06Z');
    INSERT INTO ticket_history VALUES (4, 'old-uuid','2025-01-02T03:04:05Z','registered','Заявка принята');
    CREATE TABLE knowledge_outbox (id TEXT PRIMARY KEY, proposal TEXT NOT NULL, retry_at INTEGER NOT NULL DEFAULT 0);
    INSERT INTO knowledge_outbox VALUES ('existing', '{}', 100);
  `)
  legacy.close()

  for (let launch = 0; launch < 2; launch++) {
    const db = openDatabase(file)
    try {
      migrate(db)
      assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, schemaVersion)
      assert.deepEqual(
        { ...db.prepare('SELECT seq, ticket_id FROM inbox_entries').get() },
        { seq: 1, ticket_id: 'old-uuid' },
      )
      assert.equal(db.prepare('SELECT count(*) AS n FROM inbox_entries').get()?.n, 1)
      assert.deepEqual(
        {
          ...db
            .prepare(
              'SELECT originalText, text, suggestionSource, phase, requestedService FROM tickets',
            )
            .get(),
        },
        {
          originalText: 'Принтер',
          text: 'Принтер с уточнением',
          suggestionSource: 'Локальный имитатор',
          phase: null,
          requestedService: null,
        },
      )
      assert.deepEqual(
        { ...db.prepare('SELECT sequence, at, note FROM ticket_history').get() },
        {
          sequence: 4,
          at: '2025-01-02T03:04:05Z',
          note: 'Заявка принята',
        },
      )
      assert.deepEqual(
        { ...db.prepare('SELECT id, chat_id, retry_at FROM knowledge_outbox').get() },
        {
          id: 'existing',
          chat_id: null,
          retry_at: 100,
        },
      )
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    } finally {
      db.close()
    }
  }
})

test('the SQL counts tickets until acknowledgement and includes all five clinics', () => {
  const db = openDatabase(':memory:')
  try {
    migrate(db)
    const insert =
      db.prepare(`INSERT INTO tickets(id, eventId, clinic, author, originalText, text, status, createdAt, updatedAt)
      VALUES (?, ?, ?, 'demo', 'Текст', 'Текст', ?, '2026-01-01', '2026-01-01')`)
    const statuses = [
      'registered',
      'review',
      'requested_info',
      'queued',
      'delivered',
      'in_progress',
      'done',
    ]
    statuses.forEach((status, i) => insert.run('ticket-' + i, 'event-' + i, 'МХЦ', status))
    insert.run('another', 'event-0', 'Детская', 'queued')
    db.prepare(
      `INSERT INTO delivery_outbox(ticket_id,acknowledged) SELECT id,1 FROM tickets WHERE status IN ('delivered','in_progress','done')`,
    ).run()
    // No false positive: a workflow label alone is not evidence that the receiver accepted it.
    insert.run('no-ack', 'event-1', 'Детская', 'delivered')
    assert.deepEqual(
      db
        .prepare(pendingReport)
        .all()
        .map((row) => [row.clinic, row.pending]),
      [
        ['МХЦ', 4],
        ['Детская', 2],
        ['Реабилитация', 0],
        ['Стоматология', 0],
        ['Диагностика', 0],
      ],
    )
  } finally {
    db.close()
  }
})

test('two application versions cannot silently overwrite a newer or partially upgraded scheme', () => {
  const db = openDatabase(':memory:')
  try {
    db.exec('CREATE TABLE integration_api_keys (preexisting_data TEXT)')
    assert.throws(() => migrate(db), /integration_api_keys/)
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 0)
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='clinics'").get(), undefined)
    db.exec(`PRAGMA user_version = ${schemaVersion + 1}`)
    assert.throws(() => migrate(db), /поддерживает до/)
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, schemaVersion + 1)
  } finally {
    db.close()
  }
})

test('concurrent cold starts share one migration and populate the clinic ledger exactly once', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'xxi-concurrent-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const file = join(directory, 'tickets.sqlite')
  const moduleUrl = new URL('../src/infrastructure/sqlite/connection.ts', import.meta.url).href
  const children = await Promise.all(
    Array.from({ length: 5 }, () =>
      execute(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
      import { getDb } from ${JSON.stringify(moduleUrl)};
      console.log(getDb().prepare('PRAGMA user_version').get().user_version);
    `,
        ],
        { env: { ...process.env, DB_PATH: file } },
      ),
    ),
  )
  assert.ok(children.every((child) => child.stdout.trim() === String(schemaVersion)))
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    assert.deepEqual(
      db
        .prepare('SELECT name FROM clinics ORDER BY sortOrder')
        .all()
        .map((c) => c.name),
      [...clinics],
    )
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
  } finally {
    db.close()
  }
})
