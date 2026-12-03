/** Stable application API for scripts. The browser and REST adapters use the same operations. */
export { decide } from '../features/dispatch/decision.ts'
export { clarify, advance } from '../features/tickets/lifecycle.ts'
export { retryAfterReconciliation, retryDelivery } from '../features/delivery/recovery.ts'
export { report } from '../infrastructure/sqlite/report.ts'
export { EngineError } from './errors.ts'
export { accounts, requireActor, type Account, type Role } from '../features/access/accounts.ts'
export { createTicket, reserveEventId } from '../features/intake/requests.ts'
export {
  ticketDetail,
  listTickets,
  transcript,
  type Ticket,
  type Status,
  type HistoryItem,
  type ChatMessage,
} from '../infrastructure/sqlite/tickets.ts'
