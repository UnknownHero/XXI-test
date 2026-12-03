import type { Account } from '../../domain/access.ts'

/** The same bound predicate protects the feed, card, public number and decision lookup. */
export function ticketScope(actor: Account) {
  switch (actor.role) {
    case 'admin':
      return { where: 'tickets.clinic = ?', args: [actor.clinic] }
    case 'service':
      return {
        where:
          "tickets.route = ? AND tickets.status IN ('queued','delivered','in_progress','done')",
        args: [actor.department],
      }
    case 'dispatcher':
      return { where: '1 = 1', args: [] }
  }
}
