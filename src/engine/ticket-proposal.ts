import type { ChatTemplate, KnowledgeInput } from '../knowledge-client'
import { isSupplyRequest, supplyProposal } from '../supply-intake'
import { matchingCard } from '../typed-turn'

export function proposalInput(template: KnowledgeInput | null): KnowledgeInput | null {
  if (!template) return null
  const { title, description, fields, fieldSpecs } = template
  return { title, description, fields, fieldSpecs }
}

export function priorTicketProposal(prior: ChatTemplate | null, latest: string) {
  if (prior?.status !== 'proposed') return null
  if (/вместо|ошиб(?:ся|лась)|на самом деле|не нужны|отмен[яи]|друг(?:ой|ая) (?:вопрос|заявка)/iu.test(latest)) return null
  if (isSupplyRequest(latest) && !matchingCard([prior], latest) && supplyProposal(latest)?.title !== prior.title) return null
  return prior
}

export function prepareTicketProposal(original: string, model?: KnowledgeInput | null) {
  const fallback = supplyProposal(original)
  if (!model) return fallback
  if (!fallback) return model
  const specs = model.fieldSpecs ?? []
  const quantity = specs.find(s => s.type === 'number' && /колич|сколько|число/iu.test(s.label))
  const date = specs.find(s => s.type === 'date')
  const kind = specs.find(s => /вид|тип|характеристик|спецификац|модель|назначени/iu.test(s.label))
  const description = /снабжени|закуп|заказ|пополн|поставк|приобретени/iu.test(model.title + ' ' + model.description)
    ? model.description : 'Снабжение клиники. ' + model.description.slice(0, 575)
  if (quantity && date && kind) {
    return { ...model, description, fieldSpecs: specs.map(field => {
      if (field === quantity) return { ...field, required: true, integer: true, min: Math.max(1, field.min ?? 1) }
      if (field === date || field === kind) return { ...field, required: true }
      return field
    }) }
  }
  return { ...fallback, title: model.title, description }
}
