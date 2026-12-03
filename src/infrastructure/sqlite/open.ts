import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const lockTimeoutMs = 10_000

function enableWriteAheadLog(db: DatabaseSync) {
  // On first open two readers can race to promote the journal. SQLite reports
  // SQLITE_BUSY immediately for this lock upgrade, even with a busy_timeout.
  const deadline = performance.now() + lockTimeoutMs
  const pause = new Int32Array(new SharedArrayBuffer(4))
  for (;;) {
    try {
      db.exec('PRAGMA journal_mode = WAL')
      return
    } catch (error) {
      const remaining = deadline - performance.now()
      const code = error instanceof Error && 'errcode' in error ? error.errcode : undefined
      if (typeof code !== 'number' || (code & 255) !== 5 || remaining <= 0) throw error
      Atomics.wait(pause, 0, 0, Math.min(25, remaining))
    }
  }
}

/** Shared connection settings for the ticket ledger and the independent destination queue. */
export function openDatabase(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true })
  const db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA busy_timeout = ${lockTimeoutMs}`)
    enableWriteAheadLog(db)
    db.exec('PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
