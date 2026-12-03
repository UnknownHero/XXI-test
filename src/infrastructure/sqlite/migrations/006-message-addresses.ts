import type { DatabaseSync } from 'node:sqlite'

export function messageAddresses(db: DatabaseSync) {
  const recipient =
    "recipient TEXT CHECK(recipient IN ('agent','dispatcher','applicant','thread','system','ИТ','Эксплуатация'))"
  db.exec(`
    ALTER TABLE chat_messages ADD COLUMN ${recipient};
    ALTER TABLE ticket_history ADD COLUMN ${recipient};
    ALTER TABLE ticket_history ADD COLUMN senderId TEXT;
  `)
}
