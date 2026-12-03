import { openDatabase } from './open.ts'
import { migrate, schemaVersion } from './migrate.ts'
import { openQueueStore } from './receiver.ts'

/** Inspect the effective schema (including all ALTERs) without opening an employee's database. */
export function schemaSnapshot(which: 'ledger' | 'receiver') {
  const db = openDatabase(':memory:')
  try {
    if (which === 'ledger') migrate(db)
    else openQueueStore(db)
    const rows = db
      .prepare(
        `SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'
      ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name`,
      )
      .all()
    return (
      `-- ${which === 'ledger' ? 'requests.sqlite · v' + schemaVersion : 'queue.sqlite · HTTP receiver'}\n` +
      rows.map((row) => String(row.sql).trim() + ';').join('\n\n')
    )
  } finally {
    db.close()
  }
}
