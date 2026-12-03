import { needRole } from '../access/accounts.ts'
import { awaitAnalysis } from '../intake/analysis.ts'
import { transaction } from '../../infrastructure/sqlite/ledger.ts'
import { dispatch } from '../../infrastructure/sqlite/repositories/dispatch.ts'
import { ticketDetail } from '../../infrastructure/sqlite/tickets.ts'

export function delegateToAgent(
  actorId: string,
  id: string,
  text: string,
  eventId: string,
  expectedVersion: number,
) {
  const actor = needRole(actorId, 'dispatcher')
  return transaction(() => {
    const ticket = ticketDetail(actor.id, id)
    if (!dispatch.delegate(id, text, eventId, expectedVersion, actor.id)) return ticket
    awaitAnalysis(
      id,
      'reanalysis_wait',
      'Переданная диспетчером заявка ожидает повторного разбора.',
    )
    return ticketDetail(actor.id, id)
  })
}
