import type { DatabaseSync } from 'node:sqlite'

/** Adopt the tables previously created lazily by request handlers. */
export function workflowSupport(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS demo_sessions (
      token TEXT PRIMARY KEY,
      actor TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_settings (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_calls (
      id TEXT PRIMARY KEY,
      ticketId TEXT,
      chatId TEXT,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      source TEXT NOT NULL,
      model TEXT NOT NULL,
      thinking TEXT NOT NULL,
      startedAt TEXT NOT NULL,
      finishedAt TEXT,
      wallMs INTEGER,
      decision TEXT,
      errorCode TEXT,
      turns TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS calls_by_ticket ON agent_calls(ticketId);
    CREATE INDEX IF NOT EXISTS calls_by_chat ON agent_calls(chatId);

    CREATE TABLE IF NOT EXISTS chat_knowledge (
      chat_id TEXT PRIMARY KEY REFERENCES chats(id),
      template TEXT
    );
    CREATE TABLE IF NOT EXISTS knowledge_activity (
      seq INTEGER PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id),
      at TEXT NOT NULL,
      operation TEXT NOT NULL,
      note TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS knowledge_activity_chat ON knowledge_activity(chat_id, seq);
    CREATE TABLE IF NOT EXISTS knowledge_outbox (
      id TEXT PRIMARY KEY,
      proposal TEXT NOT NULL,
      retry_at INTEGER NOT NULL DEFAULT 0,
      chat_id TEXT REFERENCES chats(id)
    );

    CREATE TABLE IF NOT EXISTS manual_form_partial (
      actor TEXT NOT NULL,
      kind TEXT NOT NULL,
      target TEXT NOT NULL,
      revision TEXT NOT NULL,
      body TEXT NOT NULL,
      PRIMARY KEY (actor, kind, target)
    );
    CREATE TABLE IF NOT EXISTS manual_form_receipts (
      actor TEXT NOT NULL,
      request_id TEXT NOT NULL,
      hash TEXT NOT NULL,
      ticket_id TEXT NOT NULL REFERENCES tickets(id),
      PRIMARY KEY (actor, request_id)
    );
    CREATE TABLE IF NOT EXISTS service_reply_receipts (
      ticketId TEXT REFERENCES tickets(id),
      actor TEXT,
      event TEXT,
      signature TEXT NOT NULL,
      PRIMARY KEY (ticketId, actor, event)
    );
    CREATE TABLE IF NOT EXISTS delivered_supplement_receipts (
      ticket_id TEXT NOT NULL REFERENCES tickets(id),
      event_key TEXT NOT NULL,
      revision INTEGER NOT NULL,
      content TEXT NOT NULL,
      PRIMARY KEY (ticket_id, event_key)
    );
  `)
  const outboxColumns = db.prepare('PRAGMA table_info(knowledge_outbox)').all()
  if (!outboxColumns.some((column) => column.name === 'chat_id')) {
    db.exec('ALTER TABLE knowledge_outbox ADD COLUMN chat_id TEXT REFERENCES chats(id)')
  }
}
