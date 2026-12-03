import { EngineError } from '../engine/errors.ts'
import { sessionActor } from '../features/access/demo-session.server.ts'
import { sessionCommands } from './commands/session.ts'
import { requestCommands } from './commands/requests.ts'
import { conversationCommands } from './commands/conversations.ts'
import { deliveryCommands } from './commands/delivery.ts'
import { knowledgeCommands } from './commands/knowledge.ts'
import { technicalCommands } from './commands/technical.ts'

/** Browser RPC directory. Each group colocates input validation, authorization and its use case. */
export const operations = {
  ...sessionCommands,
  ...requestCommands,
  ...conversationCommands,
  ...deliveryCommands,
  ...knowledgeCommands,
  ...technicalCommands,
}
export type Operation = keyof typeof operations
function isOperation(value: unknown): value is Operation {
  return typeof value === 'string' && Object.hasOwn(operations, value)
}
export function handle(raw: unknown) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    !Object.hasOwn(raw, 'op') ||
    !('op' in raw)
  )
    throw new EngineError(400, 'Не указана операция')
  const { op, ...fields } = raw
  if (!isOperation(op)) throw new EngineError(400, 'Неизвестная операция')
  return operations[op].invoke(fields, sessionActor)
}
