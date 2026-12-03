import { z } from 'zod'
import { listTickets, retryAfterReconciliation, retryDelivery } from '../../engine/api'
import { byId, dispatcherCommand, noFields } from '../command-input'
import { changeQueueMode, inspectQueue, queueModes } from '../../features/delivery/queue-client'

async function readQueue(actorId: string) {
  const tickets = listTickets(actorId)
  const pending = tickets.filter((ticket) => ticket.status === 'queued')
  const numbers = new Map(tickets.map((ticket) => [ticket.id, ticket.number]))
  try {
    const { mode, tasks } = await inspectQueue()
    return {
      mode,
      pending,
      receiverError: null,
      tasks: tasks.map((task) => ({
        ...task,
        number: numbers.get(task.ticket_id) ?? null,
      })),
    }
  } catch {
    return {
      mode: null,
      tasks: [],
      pending,
      receiverError: 'Приёмник недоступен. Регистрация заявок доступна.',
    }
  }
}

export const deliveryCommands = {
  queue: dispatcherCommand(noFields, (actor) => readQueue(actor.id)),
  retry: dispatcherCommand(noFields, (actor) => retryDelivery(actor.id)),
  queueMode: dispatcherCommand(z.strictObject({ mode: z.enum(queueModes) }), (_, { mode }) =>
    changeQueueMode(mode),
  ),
  retryAfterReconciliation: dispatcherCommand(
    byId.extend({ attempt: z.int().positive() }),
    (actor, { id, attempt }) => retryAfterReconciliation(actor.id, id, attempt),
  ),
}
