import { DatabaseSync } from 'node:sqlite'
import { dirname, resolve } from 'node:path'
import { mkdirSync } from 'node:fs'

export const clinics = ['МХЦ', 'Детская', 'Реабилитация', 'Стоматология', 'Диагностика'] as const
export type Phase =
  | 'registered'
  | 'analysis_wait'
  | 'analysis_started'
  | 'analysis_retry'
  | 'recommendation_ready'
  | 'dispatcher_replied'
  | 'dispatcher_claimed'
  | 'manual_review'
  | 'dispatcher_route_wait'
  | 'dispatcher_question_wait'
  | 'question_sent'
  | 'author_wait'
  | 'author_replied'
  | 'reanalysis_wait'
  | 'route_confirmed'
  | 'delivery_wait'
  | 'delivery_started'
  | 'delivery_retry'
  | 'delivery_retry_requested'
  | 'delivered'
  | 'service_message'
  | 'service_wait'
  | 'in_progress'
  | 'done'

const connections = new Map<string, DatabaseSync>()
let savepointSerial = 0

export function displayNumber(seq: number | bigint) {
  return 'E' + String(seq).padStart(2, '0')
}

// The caller holds BEGIN IMMEDIATE until both the ticket/chat and its registry row exist.
export function nextInboxSequence(db: DatabaseSync) {
  if (!db.isTransaction) throw new Error('Для резервирования номера нужна транзакция.')
  const last = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='inbox_entries'").get()
  let next = Number(last?.seq ?? 0) + 1
  const existing = db.prepare('SELECT 1 FROM tickets WHERE id=?')
  while (existing.get(displayNumber(next))) next++
  return next
}

export function openDatabase(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(
    'PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON',
  )
  return db
}

export function getDb(): DatabaseSync {
  const path = process.env.DB_PATH || './data/tickets.sqlite'
  const cached = connections.get(path)
  if (cached) return cached
  const db = openDatabase(path)
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinics(name TEXT PRIMARY KEY, sortOrder INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tickets(
      id TEXT PRIMARY KEY, eventId TEXT NOT NULL, clinic TEXT NOT NULL REFERENCES clinics(name),
      author TEXT NOT NULL, originalText TEXT NOT NULL, text TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('registered','review','requested_info','queued','delivered','in_progress','done')),
      suggestion TEXT, reply TEXT, route TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      lastError TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
      dueAt INTEGER NOT NULL DEFAULT 0, leaseUntil INTEGER NOT NULL DEFAULT 0, leaseToken TEXT,
      UNIQUE(clinic,eventId)
    );
    CREATE INDEX IF NOT EXISTS tickets_for_worker ON tickets(status,dueAt,leaseUntil);
    CREATE INDEX IF NOT EXISTS active_leases ON tickets(leaseUntil);
    CREATE INDEX IF NOT EXISTS tickets_by_external_event ON tickets(eventId);
    CREATE TABLE IF NOT EXISTS form_event_counter(
      id INTEGER PRIMARY KEY CHECK(id=1),
      last_number INTEGER NOT NULL CHECK(typeof(last_number)='integer' AND last_number>=3)
    );
    -- E01 through E03 identify the fixed examples offered by the form.
    INSERT OR IGNORE INTO form_event_counter(id,last_number) VALUES(1,3);
    CREATE TABLE IF NOT EXISTS ticket_history(
      sequence INTEGER PRIMARY KEY, ticketId TEXT NOT NULL REFERENCES tickets(id),
      at TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ticket_events ON ticket_history(ticketId,sequence);
  `)
  // Chats and tickets share a single sequence, including on an installation
  // where only the worker has opened the database so far.
  db.exec(`
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, clinic TEXT NOT NULL,
        title TEXT NOT NULL, draft TEXT, ticket_id TEXT UNIQUE REFERENCES tickets(id)
      );
      CREATE INDEX IF NOT EXISTS chats_owner ON chats(owner);
      CREATE TABLE IF NOT EXISTS chat_messages (
        seq INTEGER PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id),
        role TEXT NOT NULL CHECK(role IN ('user','assistant')), text TEXT NOT NULL,
        event_key TEXT, UNIQUE(chat_id,event_key)
      );
      CREATE INDEX IF NOT EXISTS chat_messages_order ON chat_messages(chat_id,seq);
      CREATE TABLE IF NOT EXISTS chat_message_sources (
        seq INTEGER PRIMARY KEY REFERENCES chat_messages(seq),
        source TEXT NOT NULL CHECK(source IN ('agent','fixture','system')), model TEXT
      );
      CREATE TABLE IF NOT EXISTS chat_pending (
        chat_id TEXT PRIMARY KEY REFERENCES chats(id), event_key TEXT NOT NULL,
        token TEXT NOT NULL, lease_until INTEGER NOT NULL, error TEXT,
        FOREIGN KEY(chat_id,event_key) REFERENCES chat_messages(chat_id,event_key)
      );
    `)
  // Web and worker may open a pre-Pi database at the same time.
  db.exec('BEGIN IMMEDIATE')
  try {
    const cols = db.prepare('PRAGMA table_info(tickets)').all()
    if (!cols.some((column) => column.name === 'suggestionSource')) {
      db.exec(
        "ALTER TABLE tickets ADD COLUMN suggestionSource TEXT; UPDATE tickets SET suggestionSource='Локальный имитатор' WHERE suggestion IS NOT NULL",
      )
    }
    if (!cols.some((column) => column.name === 'analysisAttempts')) {
      db.exec('ALTER TABLE tickets ADD COLUMN analysisAttempts INTEGER NOT NULL DEFAULT 0')
    }
    if (!cols.some((column) => column.name === 'phase'))
      db.exec('ALTER TABLE tickets ADD COLUMN phase TEXT')
    if (!cols.some((column) => column.name === 'currentQuestion'))
      db.exec('ALTER TABLE tickets ADD COLUMN currentQuestion TEXT')
    if (!cols.some((column) => column.name === 'manual'))
      db.exec(
        'ALTER TABLE tickets ADD COLUMN manual INTEGER NOT NULL DEFAULT 0 CHECK(manual IN (0,1))',
      )
    if (!cols.some((column) => column.name === 'suggestedResponder'))
      db.exec(
        "ALTER TABLE tickets ADD COLUMN suggestedResponder TEXT CHECK(suggestedResponder IN ('applicant','dispatcher','service'))",
      )
    if (!cols.some((column) => column.name === 'dispatcherClaimed'))
      db.exec('ALTER TABLE tickets ADD COLUMN dispatcherClaimed INTEGER NOT NULL DEFAULT 0')
    const messageCols = db.prepare('PRAGMA table_info(chat_messages)').all()
    if (!messageCols.some((column) => column.name === 'at'))
      db.exec('ALTER TABLE chat_messages ADD COLUMN at TEXT')
    db.exec(`CREATE TRIGGER IF NOT EXISTS timestamp_chat_message AFTER INSERT ON chat_messages WHEN NEW.at IS NULL
      BEGIN UPDATE chat_messages SET at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE seq=NEW.seq; END;
      CREATE TABLE IF NOT EXISTS chat_knowledge(chat_id TEXT PRIMARY KEY REFERENCES chats(id),template TEXT)`)
    if (!cols.some((column) => column.name === 'fieldState')) db.exec('ALTER TABLE tickets ADD COLUMN fieldState TEXT')
    const pendingCols = db.prepare('PRAGMA table_info(chat_pending)').all()
    if (!pendingCols.some((column) => column.name === 'retry_at'))
      db.exec('ALTER TABLE chat_pending ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0')
    if (!pendingCols.some((column) => column.name === 'retries'))
      db.exec('ALTER TABLE chat_pending ADD COLUMN retries INTEGER NOT NULL DEFAULT 0')
    const eventCols = db.prepare('PRAGMA table_info(ticket_history)').all()
    if (!eventCols.some((column) => column.name === 'messageKey')) db.exec('ALTER TABLE ticket_history ADD COLUMN messageKey TEXT')
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS ticket_message_key ON ticket_history(ticketId,messageKey) WHERE messageKey IS NOT NULL')
    if (!eventCols.some((column) => column.name === 'speaker'))
      db.exec('ALTER TABLE ticket_history ADD COLUMN speaker TEXT')
    if (!eventCols.some((column) => column.name === 'text'))
      db.exec('ALTER TABLE ticket_history ADD COLUMN text TEXT')
    if (!eventCols.some((column) => column.name === 'attempt'))
      db.exec('ALTER TABLE ticket_history ADD COLUMN attempt INTEGER')
    if (!eventCols.some((column) => column.name === 'nextAttemptAt'))
      db.exec('ALTER TABLE ticket_history ADD COLUMN nextAttemptAt TEXT')
    db.exec(`
      CREATE TABLE IF NOT EXISTS inbox_entries(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id TEXT UNIQUE REFERENCES chats(id), ticket_id TEXT UNIQUE REFERENCES tickets(id),
        CHECK(chat_id IS NOT NULL OR ticket_id IS NOT NULL)
      );
      INSERT INTO inbox_entries(chat_id,ticket_id)
        SELECT c.id,t.id FROM tickets t LEFT JOIN chats c ON c.ticket_id=t.id
        WHERE NOT EXISTS (SELECT 1 FROM inbox_entries i WHERE i.ticket_id=t.id)
        ORDER BY t.rowid;
      INSERT INTO inbox_entries(chat_id)
        SELECT c.id FROM chats c WHERE c.ticket_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM inbox_entries i WHERE i.chat_id=c.id)
        ORDER BY c.rowid;
    `)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  const seed = db.prepare('INSERT OR IGNORE INTO clinics(name,sortOrder) VALUES (?,?)')
  clinics.forEach((name, index) => seed.run(name, index))
  connections.set(path, db)
  return db
}

export function transaction<T>(callback: () => T): T {
  const db = getDb()
  const nested = db.isTransaction
  const name = 'nested_' + ++savepointSerial
  db.exec(nested ? 'SAVEPOINT ' + name : 'BEGIN IMMEDIATE')
  try {
    const result = callback()
    db.exec(nested ? 'RELEASE SAVEPOINT ' + name : 'COMMIT')
    return result
  } catch (error) {
    if (nested) db.exec('ROLLBACK TO SAVEPOINT ' + name + '; RELEASE SAVEPOINT ' + name)
    else db.exec('ROLLBACK')
    throw error
  }
}

// Called inside the same transaction as the action that produced this event.
export function remember(
  id: string,
  phase: Phase,
  note: string,
  attempt: number | null = null,
  nextAttemptAt: string | null = null,
  message?: { speaker: 'applicant' | 'dispatcher' | 'agent'; text: string },
) {
  const db = getDb()
  const at = new Date().toISOString()
  db.prepare(
    'INSERT INTO ticket_history(ticketId,at,status,note,attempt,nextAttemptAt,speaker,text) VALUES (?,?,?,?,?,?,?,?)',
  ).run(
    id,
    at,
    phase,
    note,
    attempt,
    nextAttemptAt,
    message?.speaker ?? null,
    message?.text ?? null,
  )
  db.prepare('UPDATE tickets SET phase=?,updatedAt=? WHERE id=?').run(phase, at, id)
}
