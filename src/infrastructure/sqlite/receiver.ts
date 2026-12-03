import type { DatabaseSync } from 'node:sqlite'
import { queueModeSchema, type DeliveryTask, type QueueMode } from '../../domain/delivery.ts'

/** Only this service owns the destination database. Tasks are immutable after acceptance. */
export function openQueueStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS queue_state (id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL);
    INSERT OR IGNORE INTO queue_state(id, mode) VALUES (1, 'up');
    CREATE TABLE IF NOT EXISTS queue_tasks (
      ticket_id TEXT PRIMARY KEY, clinic TEXT NOT NULL, text TEXT NOT NULL,
      route TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `)
  const readMode = db.prepare('SELECT mode FROM queue_state WHERE id = 1')
  const writeMode = db.prepare('UPDATE queue_state SET mode = ? WHERE id = 1')
  const list = db.prepare(
    'SELECT ticket_id, clinic, text, route, created_at FROM queue_tasks ORDER BY rowid DESC',
  )
  const insert = db.prepare(`
    INSERT INTO queue_tasks(ticket_id, clinic, text, route, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(ticket_id) DO NOTHING
  `)
  const original = db.prepare('SELECT clinic, text, route FROM queue_tasks WHERE ticket_id = ?')
  return {
    mode: () => queueModeSchema.parse(readMode.get()?.mode),
    setMode: (mode: QueueMode) => writeMode.run(mode),
    list: () => list.all(),
    accept(task: DeliveryTask): 'created' | 'duplicate' | 'conflict' {
      const { ticket_id, clinic, text, route } = task
      if (insert.run(ticket_id, clinic, text, route, new Date().toISOString()).changes)
        return 'created'
      const prior = original.get(ticket_id)
      return prior?.clinic === clinic && prior.text === text && prior.route === route
        ? 'duplicate'
        : 'conflict'
    },
  }
}
