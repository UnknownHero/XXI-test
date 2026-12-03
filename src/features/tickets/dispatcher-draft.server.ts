import { EngineError } from '../../engine/errors'
import { getChat } from '../../chat'
import { conversationSql } from '../../infrastructure/sqlite/queries/conversation.ts'
import { getDb } from '../../engine/db'
import type { Account } from '../access/accounts'

export function readDispatcherDraft(actor: Account, id: string) {
  if (actor.role !== 'dispatcher') throw new EngineError(403, 'Операция доступна диспетчеру.')
  const row = getDb()
    .prepare(conversationSql.authorOfDraft)
    .get(id)
  if (!row) throw new EngineError(404, 'Диалог пока не содержит обращения.')
  return getChat(String(row.owner), id)
}
