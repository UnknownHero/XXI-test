import { getDb, transaction } from './connection.ts'
import type { KnowledgeInput } from '../../domain/knowledge.ts'

export function enqueueTicketProposal(ticketId: string, proposal: KnowledgeInput) {
  getDb()
    .prepare('INSERT OR IGNORE INTO knowledge_outbox(id,proposal) VALUES(?,?)')
    .run('ticket:' + ticketId + ':' + proposal.title, JSON.stringify(proposal))
}
export function enqueueChatProposal(id: string, proposal: KnowledgeInput, chatId: string) {
  return (
    getDb()
      .prepare('INSERT OR IGNORE INTO knowledge_outbox(id,proposal,chat_id) VALUES(?,?,?)')
      .run(id, JSON.stringify(proposal), chatId).changes !== 0
  )
}
export function claimProposal(now: number) {
  return transaction(() => {
    const db = getDb()
    const row = db
      .prepare(
        'SELECT id,proposal,chat_id FROM knowledge_outbox WHERE retry_at<=? ORDER BY rowid LIMIT 1',
      )
      .get(now)
    if (row)
      db.prepare('UPDATE knowledge_outbox SET retry_at=? WHERE id=?').run(now + 30_000, row.id)
    return row
  })
}
export function completeProposal(id: string) {
  return getDb().prepare('DELETE FROM knowledge_outbox WHERE id=?').run(id).changes !== 0
}
