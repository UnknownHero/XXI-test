import { checkedTurn, matchingCard } from '../../typed-turn.ts'
import type { ChatTemplate, KnowledgeContext } from '../../knowledge-client.ts'
import { completeSupplyDestination } from '../../supply-intake.ts'
import { prepareTicketProposal, priorTicketProposal } from '../../engine/ticket-proposal.ts'
import { continuesSupplyOrder, requiresManualReview } from '../../engine/routing.ts'
import { templateDestination } from '../../engine/template-destination.ts'
import type { ModelRecommendation, Recommendation, TicketAnalysis } from '../../domain/dispatch.ts'

type Card = KnowledgeContext['cards'][number]
const clarification = '\nУточнение: '

export function ticketTurn(
  text: string,
  original: string,
  lastAnswer: string | null,
  prior: ChatTemplate | null,
  question: string | null = null,
  delegated = false,
) {
  // Prefer the actual message boundary. The author can type "Уточнение:" within a message.
  const boundary =
    lastAnswer !== null && text.endsWith('\nДополнительные сведения:\n' + lastAnswer)
      ? '\nДополнительные сведения:\n'
      : clarification
  const appended = lastAnswer === null ? null : boundary + lastAnswer
  const offset =
    text === original
      ? -1
      : appended && text.endsWith(appended)
        ? text.length - appended.length
        : text.lastIndexOf(clarification)
  const latest = offset < 0 ? text : text.slice(offset + boundary.length)
  return {
    text,
    original,
    question: offset < 0 ? null : question,
    delegated,
    prior,
    latest,
    earlier: offset < 0 ? null : text.slice(0, offset),
    selectedId: prior?.status === 'verified' ? prior.id : null,
    ownProposal: priorTicketProposal(prior, latest),
  }
}

type Turn = ReturnType<typeof ticketTurn>

function quantityQuestion(question: string | null) {
  return (
    !!question &&
    !/отмен|согласован|друг(?:ая|ой) (?:служба|предмет)|вместо/iu.test(question) &&
    /сколько|количеств|больше|(?:так|слишком)\s+(?:мало|много)|достаточно|хватит|(?:дополнительн|ещ[её]).*(?:шприц|штук)|\d+\s*(?:шт|шприц)/iu.test(
      question,
    )
  )
}

function keepsQuantity(turn: Turn) {
  return (
    quantityQuestion(turn.question) &&
    /^(?:нет[, ]+)?(?:(?:больше|ещ[её])\s+(?:пока\s+)?не\s+(?:нужно|надо|требуется)|(?:этого\s+)?(?:достаточно|хватит)|оставьте как есть)[.!…]*$/iu.test(
      turn.latest.trim(),
    )
  )
}

export function continuesOrder(turn: Turn, card: Pick<Card, 'id' | 'fields' | 'fieldSpecs'>) {
  if (continuesSupplyOrder(turn.latest, card)) return true
  if (card.id !== 'syringes') return false
  if (keepsQuantity(turn)) return true
  if (turn.prior?.id !== card.id) return false
  if (quantityQuestion(turn.question) && /^[+−-]?\d+(?:[.,]\d+)?$/u.test(turn.latest.trim()))
    return true
  return (
    !!templateDestination(turn.prior) &&
    /^(?:а|да|ага|хорошо|ок(?:ей)?|понятно|принято|подтверждаю|можно отправлять|да,? можно отправлять)[.!?…]*$/iu.test(
      turn.latest.trim(),
    )
  )
}

export function continuingCard(turn: Turn, knowledge?: KnowledgeContext) {
  const card = knowledge?.cards.find((candidate) => candidate.id === turn.selectedId)
  return card && continuesOrder(turn, card) ? card : undefined
}

function verifiedForm(turn: Turn, model: ModelRecommendation, knowledge?: KnowledgeContext) {
  const cards = knowledge?.cards ?? []
  const promoted = turn.ownProposal && cards.find((card) => card.title === turn.ownProposal?.title)
  // A pre-snapshot ticket can be answered through REST without ever opening its card.
  // Recover its fields only for a continuation, including an unchanged quantity.
  const legacy = !turn.prior && turn.earlier ? matchingCard(cards, turn.original) : undefined
  const recovered = legacy && continuesOrder(turn, legacy) ? legacy : undefined
  const selected =
    cards.find((card) => card.id === model.templateId) ??
    continuingCard(turn, knowledge) ??
    matchingCard(cards, turn.latest) ??
    recovered
  // An old recommendation may point back to a syringe order after the author changed topics.
  const oldOrder = turn.prior ?? legacy
  const topicChanged =
    !!turn.earlier &&
    oldOrder?.id === 'syringes' &&
    (!selected || selected.id === oldOrder.id) &&
    !continuesOrder(turn, oldOrder)
  const published = topicChanged ? undefined : (selected ?? promoted)
  const cached =
    !knowledge &&
    turn.prior?.status === 'verified' &&
    (turn.prior.id !== 'syringes' || continuesOrder(turn, turn.prior))
      ? turn.prior
      : null
  const form = published ?? cached
  const previous =
    promoted && form?.id === promoted.id && turn.ownProposal
      ? { ...turn.ownProposal, id: promoted.id }
      : turn.prior
  return { form, previous, topicChanged }
}

function validatedRecommendation(
  model: Recommendation,
  state: ChatTemplate,
  question: string,
  turn: Turn,
): Recommendation {
  if (requiresManualReview(turn.text))
    return {
      responder: 'dispatcher',
      route: 'Уточнение',
      source: model.source,
      reply: 'Проверьте риски и порядок исполнения.',
      reason: 'Автоматического назначения по заполненным полям недостаточно.',
    }
  if (question)
    return {
      responder: 'applicant',
      route: 'Уточнение',
      source: model.source,
      reply: question,
      reason: 'Есть недостающие или недопустимые значения полей заявки.',
    }
  // A verified destination resolves ordinary department selection, not an
  // explicit escalation, a safety assessment or a conflict between services.
  if (
    model.responder === 'dispatcher' &&
    (requiresManualReview(turn.text + '\n' + model.reason) ||
      !/^(?:определите|назначьте|уточните|выберите) (?:ответственн(?:ую|ое) )?(?:службу|подразделение)(?: обеспечения)?[.!]?$/iu.test(
        model.reply.trim(),
      ))
  )
    return model
  const service =
    (continuesOrder(turn, state) ? templateDestination(state) : null) ??
    completeSupplyDestination(state)
  if (service)
    return {
      responder: 'service',
      route: service,
      source: model.source,
      reply: 'Заявка на снабжение готова к передаче в службу эксплуатации.',
      reason:
        'Характеристики, количество и срок заполнены. Снабжением клиники занимается служба эксплуатации.',
    }
  if (model.responder === 'applicant')
    return {
      responder: 'dispatcher',
      route: 'Уточнение',
      source: model.source,
      reply: 'Обязательные сведения получены. Назначьте ответственную службу.',
      reason: 'Поля проверены; осталось определить ответственного.',
    }
  return model
}

/** Checks the model suggestion against what the applicant actually supplied. No I/O. */
export function assessRecommendation(
  turn: Turn,
  model: ModelRecommendation,
  knowledge?: KnowledgeContext,
): TicketAnalysis {
  const { form, previous, topicChanged } = verifiedForm(turn, model, knowledge)
  // Offline syringe requests without a saved form use the bundled routing rule.
  const offlineSeed = !knowledge && /шприц/iu.test(turn.original)
  const proposed =
    form || turn.ownProposal || offlineSeed || topicChanged
      ? null
      : prepareTicketProposal(
          turn.earlier && !turn.prior ? turn.original : turn.latest,
          model.proposal,
        )
  const local =
    turn.ownProposal ?? (proposed ? { ...proposed, id: 'proposal:' + proposed.title } : null)
  const schema = form ?? local
  const fallback: Recommendation =
    topicChanged && model.responder === 'service' && model.route === 'Эксплуатация'
      ? {
          responder: 'dispatcher',
          route: 'Уточнение',
          source: model.source,
          reply: 'Уточните службу для изменённого обращения.',
          reason: 'Последняя реплика не соответствует выбранной форме заказа шприцев.',
        }
      : model
  if (schema && (schema.fieldSpecs?.length || schema.id === 'syringes' || local)) {
    // Older ledgers contain the earlier answer text but no saved field values.
    const base =
      !previous?.answers && turn.earlier
        ? checkedTurn(schema, turn.earlier, previous).template
        : previous
    // A standalone number is a quantity only in answer to a quantity question.
    // Never let an inferred value override the author's explicit (even invalid) number.
    const quantityReply =
      schema.id === 'syringes' &&
      schema.fields.includes('Количество') &&
      turn.question &&
      /^(?:[+−-]?\d+(?:[.,]\d+)?)$/u.test(turn.latest.trim()) &&
      quantityQuestion(turn.question) &&
      !/вид|тип|объ[её]м|дат|срок/iu.test(turn.question)
    const checked = checkedTurn(
      schema,
      quantityReply ? 'Количество: ' + turn.latest : turn.latest,
      base,
      turn.delegated || keepsQuantity(turn) ? {} : model,
    )
    const state: ChatTemplate = { ...checked.template, status: form ? 'verified' : 'proposed' }
    return {
      model,
      result: validatedRecommendation(fallback, state, checked.question, turn),
      state,
      proposed,
    }
  }
  return { model, result: fallback, state: null, proposed }
}

export function classifierContext(turn: Turn, knowledge?: KnowledgeContext) {
  const current = continuingCard(turn, knowledge)
  // Pi may omit its optional template ID if the completed values are already verifiable.
  const complete =
    current && templateDestination(checkedTurn(current, turn.latest, turn.prior).template)
  const template = turn.prior
    ? {
        title: turn.prior.title,
        fields: turn.prior.fields,
        missingFields: turn.prior.missingFields,
      }
    : undefined
  return {
    template,
    options: {
      template: complete ? undefined : template,
      knowledge: complete && knowledge ? { ...knowledge, selectedId: null } : knowledge,
    },
  }
}

export function fixtureTemplateId(turn: Turn, knowledge?: KnowledgeContext) {
  const selected =
    turn.selectedId === 'syringes' ? continuingCard(turn, knowledge)?.id : turn.selectedId
  return matchingCard(knowledge?.cards ?? [], turn.latest, selected)?.id
}
