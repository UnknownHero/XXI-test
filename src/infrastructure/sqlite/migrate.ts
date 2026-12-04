import type { DatabaseSync } from 'node:sqlite'
import { ticketLedger } from './migrations/001-ticket-ledger.ts'
import { workflowSupport } from './migrations/002-workflow-support.ts'
import { integrationKeys } from './migrations/003-integration-keys.ts'

import { dispatchLedger } from './migrations/004-dispatch-ledger.ts'

import { requestedService } from './migrations/005-requested-service.ts'

import { messageAddresses } from './migrations/006-message-addresses.ts'

import { chatTitles } from './migrations/007-chat-titles.ts'

// Append migrations in release order. The SQLite header stores the applied count.
const migrations = [
  ticketLedger,
  workflowSupport,
  integrationKeys,
  dispatchLedger,
  requestedService,
  messageAddresses,
  chatTitles,
]
export const schemaVersion = migrations.length

function currentVersion(db: DatabaseSync) {
  const version = Number(db.prepare('PRAGMA user_version').get()!.user_version)
  if (version > schemaVersion) {
    throw new Error(
      `База использует схему v${version}. Приложение поддерживает до v${schemaVersion}.`,
    )
  }
  return version
}

export function migrate(db: DatabaseSync) {
  if (currentVersion(db) === schemaVersion) return
  db.exec('BEGIN IMMEDIATE')
  try {
    // Another process may have upgraded the database while we waited for its write lock.
    for (let index = currentVersion(db); index < migrations.length; index++) {
      migrations[index](db)
      db.exec(`PRAGMA user_version = ${index + 1}`)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
