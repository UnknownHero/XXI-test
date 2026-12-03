import type { DatabaseSync } from 'node:sqlite'

export function integrationKeys(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE integration_api_keys (
      id TEXT PRIMARY KEY NOT NULL,
      actor_id TEXT NOT NULL,
      secret_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    ) STRICT;
  `)
}
