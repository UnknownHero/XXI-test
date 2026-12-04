export const services = ['ИТ', 'Эксплуатация'] as const
export type Service = (typeof services)[number]
export const routes = [...services, 'Уточнение'] as const
export type Route = (typeof routes)[number]

export const responders = ['applicant', 'dispatcher', 'service'] as const
export type Responder = (typeof responders)[number]

export const statuses = [
  'registered',
  'review',
  'requested_info',
  'queued',
  'delivered',
  'in_progress',
  'done',
] as const
export type Status = (typeof statuses)[number]

/** A service joins the ticket thread at assignment, not at recommendation or delivery ACK. */
export function connectedDepartment(ticket: { status: Status; route: Service | null }) {
  return ['queued', 'delivered', 'in_progress'].includes(ticket.status) ? ticket.route : null
}

export const phases = [
  'registered',
  'analysis_wait',
  'analysis_started',
  'analysis_retry',
  'recommendation_ready',
  'dispatcher_replied',
  'dispatcher_claimed',
  'agent_delegated',
  'manual_review',
  'dispatcher_route_wait',
  'dispatcher_question_wait',
  'question_sent',
  'author_wait',
  'author_replied',
  'author_message',
  'reanalysis_wait',
  'route_confirmed',
  'delivery_wait',
  'delivery_started',
  'delivery_retry',
  'delivery_conflict',
  'delivery_blocked',
  'delivery_retry_requested',
  'delivered',
  'service_message',
  'service_wait',
  'in_progress',
  'done',
] as const
export type Phase = (typeof phases)[number]
