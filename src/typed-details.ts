import { ticketDetail } from './engine/api'
import { getDb } from './engine/db'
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
  // Reading an old thread can fill in its fields. Never resend its pending question.
  getDb()
    .prepare(
      "UPDATE tickets SET fieldState=? WHERE id=? AND fieldState IS NULL AND text=? AND status='requested_info'",
    )
    .run(JSON.stringify(template), id, current.text)
  return ticketDetail(actorId, id)
}
