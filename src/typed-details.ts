import { ticketDetail } from './engine/api'
import { readSnapshot } from './infrastructure/sqlite/connection.ts'
import { forms } from './infrastructure/sqlite/repositories/forms.ts'
import { chatKnowledge } from './knowledge-client'
import { checkedTurn, matchingCard } from './typed-turn'

type Detail = ReturnType<typeof ticketDetail>

export function automaticQuestion(ticket: Detail) {
  return (
    ticket.status === 'requested_info' &&
    ticket.decidedBy === 'auto' &&
    !ticket.manual &&
    ticket.history.findLast((h) => h.status === 'question_sent' || h.status === 'requested_info')
      ?.speaker !== 'dispatcher'
  )
}

// A projected chat template can predate typed ticket state. Never replace a
// stored decision snapshot, or infer a form for a human question.
export function legacyQuestion(ticket: Detail) {
  if (
    !automaticQuestion(ticket) ||
    ticket.template?.answers ||
    ticket.template?.assignedQuestion !== undefined ||
    !forms.lacksTicketSnapshot(ticket.id)
  )
    return null
  const key = JSON.stringify([
    ticket.id,
    ticket.questionRevision,
    ticket.currentQuestion,
    ticket.decisionVersion,
    ticket.text,
    ticket.template,
  ])
  return { key, text: ticket.text, prior: ticket.template }
}

export async function recoverLegacyForm(question: NonNullable<ReturnType<typeof legacyQuestion>>) {
  if (!process.env.KNOWLEDGE_URL) return null
  try {
    const { cards } = await chatKnowledge(question.text, question.prior?.id ?? null)
    const card = matchingCard(cards, question.text, question.prior?.id)
    return card?.fieldSpecs?.length
      ? checkedTurn(card, question.text, question.prior).template
      : null
  } catch {
    return null
  }
}

export async function hydratedTicketDetail(actorId: string, id: string) {
  const read = () =>
    readSnapshot(() => {
      const current = ticketDetail(actorId, id)
      const ticket =
        current.status === 'requested_info' &&
        !automaticQuestion(current) &&
        !current.template?.assignedQuestion
          ? { ...current, template: null }
          : current
      return { ticket, question: legacyQuestion(ticket) }
    })
  const { ticket, question } = read()
  if (!question) return ticket
  const template = await recoverLegacyForm(question)
  const latest = read()
  if (!latest.question) return latest.ticket
  return { ...latest.ticket, template: latest.question.key === question.key ? template : null }
}
