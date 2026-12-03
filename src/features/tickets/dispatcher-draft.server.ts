import { EngineError } from '../../engine/errors'
import { getChat } from '../../chat'
import { chatTurns } from '../../infrastructure/sqlite/repositories/chat-turns.ts'
import type { Account } from '../access/accounts'

export function readDispatcherDraft(actor: Account, id: string) {
  if (actor.role !== 'dispatcher') throw new EngineError(403, 'Операция доступна диспетчеру.')
  const owner = chatTurns.draftOwner(id)
  if (!owner) throw new EngineError(404, 'Диалог пока не содержит обращения.')
  return getChat(owner, id)
}
