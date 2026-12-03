import { getDb } from './db'

type Operation =
  | 'index_read'
  | 'index_error'
  | 'template_selected'
  | 'template_changed'
  | 'template_reset'
  | 'proposal_queued'
  | 'proposal_delivered'
  | 'proposal_failed'

const initialized = new WeakSet<ReturnType<typeof getDb>>()

function activityDb() {
  const db = getDb()
  if (initialized.has(db)) return db
  db.exec(`CREATE TABLE IF NOT EXISTS knowledge_activity (
    seq INTEGER PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id),
    at TEXT NOT NULL, operation TEXT NOT NULL, note TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS knowledge_activity_chat ON knowledge_activity(chat_id,seq)`)
  if (!db.isTransaction) initialized.add(db)
  return db
}

export function recordKnowledgeActivity(chatId: string, operation: Operation, note: string) {
  activityDb()
    .prepare('INSERT INTO knowledge_activity(chat_id,at,operation,note) VALUES (?,?,?,?)')
    .run(chatId, new Date().toISOString(), operation, note)
}

export function knowledgeActivity(chatId: string | null | undefined): { at: string; note: string }[] {
  if (!chatId) return []
  return activityDb()
    .prepare('SELECT at,note FROM knowledge_activity WHERE chat_id=? ORDER BY seq')
    .all(chatId) as { at: string; note: string }[]
}
