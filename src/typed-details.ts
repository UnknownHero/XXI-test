import { ticketDetail } from './engine/api'
import { chatKnowledge } from './knowledge-client'
import { checkedTurn, matchingCard } from './typed-turn'

export async function hydratedTicketDetail(actorId: string, id: string) {
  const current = ticketDetail(actorId, id)
  if (
    current.status !== 'requested_info' ||
    current.template?.answers ||
    !process.env.KNOWLEDGE_URL
  )
    return current
  let knowledge
  try {
    knowledge = await chatKnowledge(current.text, current.template?.id ?? null)
  } catch {
    return current
  }
  const card = matchingCard(knowledge.cards, current.text, current.template?.id)
  if (!card?.fieldSpecs?.length) return current
  const { template } = checkedTurn(card, current.text, current.template)
  // Legacy display projection only: opening a card must not mutate its decision or its version.
  const latest = ticketDetail(actorId, id)
  return latest.decisionVersion === current.decisionVersion && !latest.template?.answers
    ? { ...latest, template }
    : latest
}
