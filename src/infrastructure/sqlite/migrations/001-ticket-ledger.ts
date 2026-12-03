import type { DatabaseSync } from 'node:sqlite'

/** One-time adoption of both unversioned installations and empty databases. */
export function ticketLedger(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinics (
      name TEXT PRIMARY KEY,
      sortOrder INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY,
      eventId TEXT NOT NULL,
      clinic TEXT NOT NULL REFERENCES clinics(name),
      author TEXT NOT NULL,
      originalText TEXT NOT NULL,
      text TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN
        ('registered', 'review', 'requested_info', 'queued', 'delivered', 'in_progress', 'done')),
      suggestion TEXT,
      reply TEXT,
      route TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      lastError TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      dueAt INTEGER NOT NULL DEFAULT 0,
      leaseUntil INTEGER NOT NULL DEFAULT 0,
      leaseToken TEXT,
      UNIQUE (clinic, eventId)
    );
    CREATE INDEX IF NOT EXISTS tickets_for_worker ON tickets(status, dueAt, leaseUntil);
    CREATE INDEX IF NOT EXISTS active_leases ON tickets(leaseUntil);
    CREATE INDEX IF NOT EXISTS tickets_by_external_event ON tickets(eventId);

    CREATE TABLE IF NOT EXISTS form_event_counter (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_number INTEGER NOT NULL CHECK (typeof(last_number) = 'integer' AND last_number >= 3)
    );
    -- E01 through E03 belong to the demonstration examples.
    INSERT OR IGNORE INTO form_event_counter(id, last_number) VALUES (1, 3);

    CREATE TABLE IF NOT EXISTS ticket_history (
      sequence INTEGER PRIMARY KEY,
      ticketId TEXT NOT NULL REFERENCES tickets(id),
      at TEXT NOT NULL,
      status TEXT NOT NULL,
      note TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ticket_events ON ticket_history(ticketId, sequence);

    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      clinic TEXT NOT NULL,
      title TEXT NOT NULL,
      draft TEXT,
      ticket_id TEXT UNIQUE REFERENCES tickets(id)
    );
    CREATE INDEX IF NOT EXISTS chats_owner ON chats(owner);

    CREATE TABLE IF NOT EXISTS chat_messages (
      seq INTEGER PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id),
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      text TEXT NOT NULL,
      event_key TEXT,
      UNIQUE (chat_id, event_key)
    );
    CREATE INDEX IF NOT EXISTS chat_messages_order ON chat_messages(chat_id, seq);
    CREATE TABLE IF NOT EXISTS chat_message_sources (
      seq INTEGER PRIMARY KEY REFERENCES chat_messages(seq),
      source TEXT NOT NULL CHECK (source IN ('agent', 'fixture', 'system')),
      model TEXT
    );
    CREATE TABLE IF NOT EXISTS chat_pending (
      chat_id TEXT PRIMARY KEY REFERENCES chats(id),
      event_key TEXT NOT NULL,
      token TEXT NOT NULL,
      lease_until INTEGER NOT NULL,
      error TEXT,
      FOREIGN KEY (chat_id, event_key) REFERENCES chat_messages(chat_id, event_key)
    );
  `)

  // Keep the historical names and sequence stable even if the demo roster changes.
  const insertClinic = db.prepare('INSERT OR IGNORE INTO clinics(name, sortOrder) VALUES (?, ?)')
  const originalClinics = ['МХЦ', 'Детская', 'Реабилитация', 'Стоматология', 'Диагностика']
  originalClinics.forEach((name, index) => insertClinic.run(name, index))

  // Pre-versioning releases added these columns incrementally. In particular,
  // suggestionSource must only be inferred when upgrading a pre-Pi database.
  const newTicketColumns = addLegacyColumns(db, 'tickets', [
    'suggestionSource TEXT',
    'analysisAttempts INTEGER NOT NULL DEFAULT 0',
    'phase TEXT',
    'currentQuestion TEXT',
    'manual INTEGER NOT NULL DEFAULT 0 CHECK (manual IN (0, 1))',
    "suggestedResponder TEXT CHECK (suggestedResponder IN ('applicant', 'dispatcher', 'service'))",
    'dispatcherClaimed INTEGER NOT NULL DEFAULT 0',
    'fieldState TEXT',
  ])
  if (newTicketColumns.has('suggestionSource')) {
    db.exec("UPDATE tickets SET suggestionSource='Локальный имитатор' WHERE suggestion IS NOT NULL")
  }
  addLegacyColumns(db, 'chat_messages', ['at TEXT'])
  addLegacyColumns(db, 'chat_pending', [
    'retry_at INTEGER NOT NULL DEFAULT 0',
    'retries INTEGER NOT NULL DEFAULT 0',
  ])
  addLegacyColumns(db, 'ticket_history', [
    'messageKey TEXT',
    'speaker TEXT',
    'text TEXT',
    'attempt INTEGER',
    'nextAttemptAt TEXT',
  ])

  db.exec(`
    CREATE TRIGGER IF NOT EXISTS timestamp_chat_message
    AFTER INSERT ON chat_messages WHEN NEW.at IS NULL
    BEGIN
      UPDATE chat_messages SET at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE seq=NEW.seq;
    END;
    CREATE UNIQUE INDEX IF NOT EXISTS ticket_message_key
      ON ticket_history(ticketId, messageKey) WHERE messageKey IS NOT NULL;

    CREATE TABLE IF NOT EXISTS inbox_entries (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT UNIQUE REFERENCES chats(id),
      ticket_id TEXT UNIQUE REFERENCES tickets(id),
      CHECK (chat_id IS NOT NULL OR ticket_id IS NOT NULL)
    );
    INSERT INTO inbox_entries(chat_id, ticket_id)
      SELECT c.id, t.id FROM tickets t LEFT JOIN chats c ON c.ticket_id = t.id
      WHERE NOT EXISTS (SELECT 1 FROM inbox_entries i WHERE i.ticket_id = t.id)
      ORDER BY t.rowid;
    INSERT INTO inbox_entries(chat_id)
      SELECT c.id FROM chats c WHERE c.ticket_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM inbox_entries i WHERE i.chat_id = c.id)
      ORDER BY c.rowid;
  `)
}

// Only called with string literals from checked-in migrations.
function addLegacyColumns(db: DatabaseSync, table: string, definitions: string[]) {
  const existing = new Set(
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => row.name),
  )
  const added = new Set<string>()
  for (const definition of definitions) {
    const name = definition.split(' ', 1)[0]
    if (existing.has(name)) continue
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`)
    added.add(name)
  }
  return added
}
