import { routes, type Route, type Service } from './ticket.ts'
import type { ChatTemplate, KnowledgeInput, FieldObservations } from './knowledge.ts'

export type Recipient =
  | { responder: 'applicant'; route: 'Уточнение' }
  | { responder: 'service'; route: Service }
  | { responder: 'dispatcher'; route: Route }

export type Recommendation = Recipient & { reply: string; reason: string; source: string }

export type ModelRecommendation = Recommendation &
  FieldObservations & {
    templateId?: string
    proposal?: KnowledgeInput | null
  }

export interface TicketAnalysis {
  model: Recipient
  result: Recommendation
  state: ChatTemplate | null
  proposed: KnowledgeInput | null
}

// The model response crosses a trust boundary. Only a service can receive a delivery.
export function readRecipient(routeValue: unknown, responder: unknown): Recipient | undefined {
  const route = routes.find((candidate) => candidate === routeValue)
  if (!route) return
  if (responder === 'dispatcher') return { responder, route }
  if (responder === 'applicant' && route === 'Уточнение') return { responder, route }
  if (responder === 'service' && route !== 'Уточнение') return { responder, route }
}

export type DispatchDecision =
  { kind: 'ask'; question: string } | { kind: 'deliver'; service: Service; note: string }

type NextStep = DispatchDecision | { kind: 'review'; subject: 'question' | 'route' }

export function nextStep(recommendation: Recommendation, autoDispatch: boolean): NextStep {
  switch (recommendation.responder) {
    case 'dispatcher':
      return { kind: 'review', subject: 'route' }
    case 'applicant':
      return autoDispatch
        ? { kind: 'ask', question: recommendation.reply }
        : { kind: 'review', subject: 'question' }
    case 'service':
      return autoDispatch
        ? { kind: 'deliver', service: recommendation.route, note: recommendation.reason }
        : { kind: 'review', subject: 'route' }
  }
}
