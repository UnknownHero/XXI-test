import {
  extractFormFields,
  fieldAnswersText,
  validateFormFields,
  type FieldSpec,
} from './field-schema'
import type { ChatTemplate, KnowledgeInput } from './knowledge-client'

export type FieldMap = Record<string, unknown>
export interface FieldObservations {
  fieldAnswers?: FieldMap
  fieldErrors?: Record<string, string>
}
type Card = KnowledgeInput & { id: string; fieldSpecs?: FieldSpec[] }

// Keep broad keyword search for catalogue retrieval separate from selecting a
// form on the user's behalf. An operational verb alone does not identify it.
const genericTerms = new Set([
  'заказ',
  'заявк',
  'услуг',
  'проверк',
  'поставк',
  'доставк',
  'оформлени',
  'оформлен',
  'пополнени',
  'выдач',
  'для',
  'при',
  'под',
  'над',
  'через',
  'между',
  'без',
  'или',
  'что',
  'как',
])
function topicTerms(text: string) {
  const words =
    text
      .toLocaleLowerCase('ru')
      .replace(/ё/gu, 'е')
      .match(/[а-яa-z0-9]{3,}/gu) || []
  return new Set(
    words
      .map((word) => {
        if (word.length < 5) return word
        const base = word.replace(
          /(?:иями|ами|ями|ого|его|ому|ему|ыми|ими|иях|ов|ев|ам|ям|ах|ях|ом|ем|ой|ей|ые|ие|ых|их|ая|яя|ое|ее|ий|ый|ую|юю|а|я|е|и|ы|у|ю|ь)$/u,
          '',
        )
        return base.length >= 3 ? base : word
      })
      .filter((word) => !genericTerms.has(word)),
  )
}
export function matchingCard<T extends { id: string; title: string }>(
  cards: T[],
  text: string,
  selectedId?: string | null,
): T | undefined {
  const selected = cards.find((card) => card.id === selectedId)
  if (selected) return selected
  const query = topicTerms(text)
  const ranked = cards
    .map((card) => {
      const terms = topicTerms(card.title)
      const matched = [...terms].filter((term) => query.has(term)).length
      const minimum = Math.max(Math.min(terms.size, 2), Math.ceil(terms.size / 2))
      return {
        card,
        matched,
        covered: terms.size ? matched / terms.size : 0,
        qualifies: matched > 0 && matched >= minimum,
      }
    })
    .filter((row) => row.qualifies)
    .sort((a, b) => b.matched - a.matched || b.covered - a.covered)
  const [first, second] = ranked
  return first && (!second || first.matched !== second.matched || first.covered !== second.covered)
    ? first.card
    : undefined
}

export function checkedTurn(
  card: Card,
  latest: string,
  previous: ChatTemplate | null | undefined,
  model: FieldObservations = {},
) {
  const prior = previous?.id === card.id ? previous : null
  const allowed = new Set(card.fields)
  const retain = (values: Record<string, unknown> = {}) =>
    Object.fromEntries(Object.entries(values).filter(([key]) => allowed.has(key)))
  const extracted = extractFormFields(card, latest)
  const proposed = model.fieldAnswers ?? {}
  const values = { ...retain(prior?.answers), ...retain(proposed), ...extracted.answers }
  const checked = validateFormFields(card, values)
  const errors: Record<string, string> = {}
  // An unrelated new answer must not clear an outstanding validation error.
  for (const [key, reason] of Object.entries(prior?.errors ?? {})) {
    if (allowed.has(key) && !Object.hasOwn(proposed, key) && !Object.hasOwn(extracted.answers, key))
      errors[key] = reason
  }
  for (const [key, reason] of Object.entries(model.fieldErrors ?? {}))
    if (allowed.has(key) && !Object.hasOwn(extracted.answers, key)) errors[key] = reason
  Object.assign(errors, checked.errors, extracted.errors)
  const answers = { ...checked.answers }
  for (const key of Object.keys(errors)) delete answers[key]
  const missingFields = card.fields.filter(
    (f) => checked.missingFields.includes(f) || Object.hasOwn(errors, f),
  )
  const template: ChatTemplate = {
    ...card,
    status: previous?.id === card.id ? previous.status : 'verified',
    answers,
    errors,
    missingFields,
  }
  const invalid = Object.entries(errors).map(([field, reason]) => '«' + field + '»: ' + reason)
  const missing = missingFields.filter((f) => !Object.hasOwn(errors, f))
  const question = [
    invalid.length ? 'Исправьте ' + invalid.join('; ') : '',
    missing.length ? 'Уточните, пожалуйста: ' + missing.join(', ') + '.' : '',
  ]
    .filter(Boolean)
    .join(' ')
  return { template, question, summary: card.title + '\n' + fieldAnswersText(card, answers) }
}
