import { z } from 'zod'
import { getChat, listChats, newChat, say, confirmChat } from '../../chat.ts'
import { takeOverChat, takeOverTicket } from '../../manual.ts'
import { manualFormOptions, submitManualForm } from '../../manual-form.ts'
import { manualFormInput } from '../../features/intake/manual-form-input.ts'
import { readDispatcherDraft } from '../../features/tickets/dispatcher-draft.server.ts'
import { visibleAvailability } from '../agent-availability.ts'
import { byId, employeeCommand, identifier, noFields } from '../command-input.ts'

const formTarget = byId.extend({ kind: z.enum(['ticket', 'chat']) })
export const conversationCommands = {
  chats: employeeCommand(noFields, (actor) => listChats(actor.id)),
  chat: employeeCommand(byId, (actor, p) => visibleAvailability(getChat(actor.id, p.id))),
  newChat: employeeCommand(noFields, (actor) => visibleAvailability(newChat(actor.id))),
  say: employeeCommand(
    byId.extend({ text: z.string().max(4000), messageId: identifier }),
    (actor, p) => say(actor.id, p.id, p.text, p.messageId),
  ),
  confirmChat: employeeCommand(byId.extend({ draftVersion: identifier }), (actor, p) =>
    confirmChat(actor.id, p.id, p.draftVersion),
  ),
  manual: employeeCommand(
    z.union([
      byId.extend({ expectedVersion: z.int().nonnegative() }),
      z.strictObject({ chatId: identifier }),
    ]),
    (actor, p) =>
      'chatId' in p
        ? takeOverChat(actor.id, p.chatId)
        : takeOverTicket(actor.id, p.id, p.expectedVersion),
  ),
  manualFormOptions: employeeCommand(formTarget, (actor, target) =>
    manualFormOptions(actor.id, target),
  ),
  manualFormSubmit: employeeCommand(
    formTarget.extend({ payload: manualFormInput }),
    (actor, { payload, ...target }) => submitManualForm(actor.id, target, payload),
  ),
  dispatcherDraft: employeeCommand(byId, (actor, p) => readDispatcherDraft(actor, p.id)),
}
