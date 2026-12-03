import type { DatabaseSync } from 'node:sqlite'
import { migrate } from './migrate.ts'
import { openDatabase } from './open.ts'

export { openDatabase } from './open.ts'
const connections = new Map<string, DatabaseSync>()
let savepointSerial = 0

export function getDb() {
  const path = process.env.DB_PATH || './data/tickets.sqlite'
  const cached = connections.get(path)
  if (cached?.isOpen) return cached
  const db = openDatabase(path)
  try {
    migrate(db)
    connections.set(path, db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** Grouped repository writes must share the caller's transaction, including history/outbox. */
export function writeConnection() {
  const db = getDb()
  if (!db.isTransaction) throw new Error('Операция репозитория требует транзакции.')
  return db
}

/** Synchronous writes only. A composed use case may roll back its own savepoint. */
type SynchronousResult<T> = T & (Extract<T, PromiseLike<unknown>> extends never ? unknown : never)

export function transaction<T>(callback: () => SynchronousResult<T>): T {
  return inTransaction('BEGIN IMMEDIATE', callback)
}

/** A multi-query read can share a snapshot without reserving the SQLite writer. */
export function readSnapshot<T>(read: () => SynchronousResult<T>): T {
  return inTransaction('BEGIN', read)
}

function inTransaction<T>(
  begin: 'BEGIN IMMEDIATE' | 'BEGIN',
  callback: () => SynchronousResult<T>,
): T {
  const db = getDb()
  const nested = db.isTransaction
  const name = 'nested_' + ++savepointSerial
  db.exec(nested ? 'SAVEPOINT ' + name : begin)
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
