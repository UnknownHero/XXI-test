import type { DatabaseSync } from 'node:sqlite'
import { emptyChatTitle, subjectTitle } from '../../../domain/chat-title.ts'

export function chatTitles(db: DatabaseSync) {
  // Repair only placeholder titles. Do not replay old turns, decisions or deliveries.
  const messages = db.prepare(
    "SELECT text FROM chat_messages WHERE chat_id=? AND role='user' ORDER BY seq",
  )
  const update = db.prepare('UPDATE chats SET title=? WHERE id=?')
  for (const chat of db.prepare('SELECT id FROM chats WHERE title=?').all(emptyChatTitle)) {
    for (const message of messages.iterate(chat.id)) {
      const title = subjectTitle(String(message.text))
      if (title) {
        update.run(title, chat.id)
        break
      }
    }
  }
}
