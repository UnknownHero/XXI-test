import { getDb } from './connection.ts'

type Operation =
  | 'index_read'
  | 'index_error'
  | 'template_selected'
  | 'template_changed'
  | 'template_reset'
  | 'proposal_queued'
  | 'proposal_delivered'
  | 'proposal_failed'

export function recordKnowledgeActivity(chatId: string, operation: Operation, note: string) {
  getDb()
    .prepare('INSERT INTO knowledge_activity(chat_id,at,operation,note) VALUES (?,?,?,?)')
    .run(chatId, new Date().toISOString(), operation, note)
}

export function knowledgeActivity(
  chatId: string | null | undefined,
): { at: string; note: string }[] {
  if (!chatId) return []
  return getDb()
    .prepare('SELECT at,note FROM knowledge_activity WHERE chat_id=? ORDER BY seq')
    .all(chatId) as { at: string; note: string }[]
}
