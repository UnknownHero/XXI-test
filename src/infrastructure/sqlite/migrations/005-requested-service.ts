import type { DatabaseSync } from 'node:sqlite'

export function requestedService(db: DatabaseSync) {
  db.exec(`ALTER TABLE tickets ADD COLUMN requestedService TEXT
    CHECK(requestedService IN ('ИТ','Эксплуатация'))`)
}
