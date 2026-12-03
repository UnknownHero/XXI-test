import { EngineError } from '../../engine/errors.ts'
import { transaction } from '../../engine/db.ts'
import { listPublishedKnowledge } from '../../knowledge-client.ts'
import { validateFormFields } from '../../field-schema.ts'
import { forms } from '../../infrastructure/sqlite/repositories/forms.ts'
import { manualReview } from '../../infrastructure/sqlite/repositories/manual-review.ts'
import { ticketDetail } from '../../infrastructure/sqlite/tickets.ts'
import { needRole } from '../access/accounts.ts'
import { applyDispatchDecision } from './decision.ts'

export async function askWithForm(
  actorId: string,
  {
    id,
    templateId,
    templateVersion,
    expectedVersion,
  }: {
    id: string
    templateId: string
    templateVersion: number
    expectedVersion: number
  },
) {
  const actor = needRole(actorId, 'dispatcher')
  function requireDecision() {
    const ticket = ticketDetail(actorId, id)
    if (
      ticket.status !== 'review' ||
      ticket.attempts !== 0 ||
      ticket.decisionVersion !== expectedVersion ||
      !['manual_review', 'dispatcher_question_wait', 'dispatcher_route_wait'].includes(ticket.phase)
    )
      throw new EngineError(409, 'Заявка изменилась или недоступна для ручного решения.')
  }
  requireDecision()
  const card = (await listPublishedKnowledge()).find(
    (c) => c.id === templateId && c.version === templateVersion,
  )
  if (!card) throw new EngineError(409, 'Версия опубликованной формы недоступна.')
  const { title, description, fields, fieldSpecs, version } = card
  return transaction(() => {
    requireDecision()
    applyDispatchDecision(
      id,
      { kind: 'ask', question: `Заполните форму «${title}»` },
      { kind: 'dispatcher', id: actor.id, name: actor.name },
      expectedVersion,
    )
    manualReview.attachQuestionForm(id, {
      id: templateId,
      title,
      description,
      fields,
      fieldSpecs,
      version,
      status: 'verified',
      answers: {},
      missingFields: validateFormFields(card, {}).missingFields,
      assignedQuestion: forms.questionRevision(id),
    })
    return ticketDetail(actorId, id)
  })
}
