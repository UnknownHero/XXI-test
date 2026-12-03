import { z } from 'zod'
import { listTickets } from '../../infrastructure/sqlite/tickets.ts'
import { listInbox } from '../../infrastructure/sqlite/inbox.ts'
import { report } from '../../infrastructure/sqlite/report.ts'
import { reserveEventId, submitTicketForm } from '../../features/intake/requests.ts'
import { delegateToAgent } from '../../features/dispatch/delegate-to-agent.ts'
import { askWithForm } from '../../features/dispatch/ask-with-form.ts'
import { decide } from '../../features/dispatch/decision.ts'
import { advance, clarify } from '../../features/tickets/lifecycle.ts'
import { dispatcherReply } from '../../manual.ts'
import { serviceReply } from '../../service-reply.ts'
import { answerDeliveredSupplement } from '../../delivered-supplement.ts'
import { hydratedTicketDetail } from '../../typed-details.ts'
import {
  eventInput,
  decisionInput,
  answerInput,
  storableText,
} from '../../domain/request-contract.ts'
import { piReady, visibleAvailability } from '../agent-availability.ts'
import { byId, dispatcherCommand, employeeCommand, identifier, noFields } from '../command-input.ts'

const text = z.string().max(4000)
const version = z.int().nonnegative()
const serviceStep = z.enum(['delivered', 'in_progress'])

async function inbox(actorId: string, cursor?: string) {
  const feed = listInbox(actorId, cursor, 20)
  const awaitingAgent = (item: (typeof feed.items)[number]) =>
    item.kind === 'chat' || item.status === 'registered'
  if (!feed.items.some((i) => awaitingAgent(i) && !i.agentPaused) || (await piReady())) return feed
  return {
    ...feed,
    items: feed.items.map((i) => (awaitingAgent(i) ? { ...i, agentPaused: true } : i)),
  }
}

export const requestCommands = {
  reserveEventId: employeeCommand(noFields, (actor) => reserveEventId(actor.id)),
  submit: employeeCommand(eventInput, (actor, event) => submitTicketForm(actor.id, event)),
  inbox: employeeCommand(z.strictObject({ cursor: identifier.optional() }), (actor, p) =>
    inbox(actor.id, p.cursor),
  ),
  list: employeeCommand(noFields, (actor) => listTickets(actor.id)),
  detail: employeeCommand(byId, async (actor, p) =>
    visibleAvailability(await hydratedTicketDetail(actor.id, p.id)),
  ),
  report: employeeCommand(noFields, (actor) => report(actor.id)),
  dispatcherReply: employeeCommand(byId.extend({ text, eventId: identifier }), (actor, p) =>
    dispatcherReply(actor.id, p.id, p.text, p.eventId),
  ),
  decide: employeeCommand(decisionInput.safeExtend({ id: identifier }), (actor, p) =>
    decide(actor.id, p.id, p.route, p.note, p.expectedVersion),
  ),
  askWithForm: dispatcherCommand(
    byId.extend({
      templateId: identifier,
      templateVersion: z.int().positive(),
      expectedVersion: version,
    }),
    (actor, input) => askWithForm(actor.id, input),
  ),
  delegateToAgent: employeeCommand(
    byId.extend({
      text: storableText(4000)
        .refine(
          (s) =>
            !/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s),
        )
        .transform((s) => s.trim()),
      eventId: identifier,
      expectedVersion: version,
    }),
    (actor, p) => delegateToAgent(actor.id, p.id, p.text, p.eventId, p.expectedVersion),
  ),
  clarify: employeeCommand(
    byId.extend({ ...answerInput.shape, recipient: z.literal('agent').optional() }),
    (actor, p) => clarify(actor.id, p.id, p.text, p.expectedVersion, p.recipient),
  ),
  supplement: employeeCommand(
    byId.extend({ key: identifier, revision: version, text }),
    (actor, p) => answerDeliveredSupplement(actor.id, p.id, p.key, p.revision, p.text),
  ),
  serviceReply: employeeCommand(
    byId.extend({ key: identifier, expectedStatus: serviceStep, text, move: z.boolean() }),
    (actor, p) => serviceReply(actor.id, p.id, p.key, p.expectedStatus, p.text, p.move),
  ),
  advance: employeeCommand(byId.extend({ expectedStatus: serviceStep }), (actor, p) =>
    advance(actor.id, p.id, p.expectedStatus),
  ),
}
