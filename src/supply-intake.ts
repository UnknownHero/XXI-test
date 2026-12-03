import { fieldSpecsFor, validateFormFields } from './field-schema'
import type { ChatTemplate, KnowledgeInput } from './knowledge-client'

const itemWords = /(?:ножниц|пинцет|степлер|карандаш|маркер|папк|ручк[аиу]|перчат|салфет|бахил|бинт|шприц|канцтовар|хозтовар|инвентар|инструмент|расходник|бумаг|картридж|тонер|клавиатур|мышк|кабел)/iu
const serviceWords = /не работа|слома|ремонт|почин|протеч|протек|доступ|консультаци|специалист|настроить|вывоз|уборк|замят|не печата|не включ/iu
const supplyIntent = /(?:нуж(?:ен|на|но|ны)|требу(?:ется|ются)|заказ|закаж|закуп|купить|приобрест|пополн|законч|поставить|поставка|поставку|выдать|выдач|доставить|снабжени)/iu
const explicitPurchase = /заказать|закаж|закуп|купить|приобрест|пополнить запас|поставка|поставку|заявка на снабжение|нуж(?:ен|на|ны) нов/iu

export function isSupplyRequest(text: string): boolean {
  return !serviceWords.test(text) && supplyIntent.test(text) && (itemWords.test(text) || explicitPurchase.test(text))
}

export function supplyProposal(text: string): KnowledgeInput | null {
  if (!isSupplyRequest(text)) return null
  const subject = text.split(/[\n.!?;]/u)[0]
    .replace(/^.*?(?:нуж(?:ны|на|но|ен)|закажите|закупить|купить|приобрести|поставить|выдать|требуются|требуется)\s+/iu, '')
    .replace(/^(?:(?:новы[ейх]|новую|новая|новый|новое|нам|ещ[её]|пожалуйста)\s+)+/iu, '')
    .replace(/^\d+\s*(?:(?:шт\.?|пар[ыа]?|штук[аи]?)\s+)?/iu, '')
    .split(/[,;]|\s+(?:к|до|для|на|в)\s+|\s+\d/u)[0].trim().slice(0, 68)
  const fields = ['Вид или характеристики', 'Количество', 'К какой дате нужны']
  return {
    title: 'Заявка на ' + (subject || 'пополнение запаса'),
    description: 'Снабжение клиники. Уточнить характеристики предмета, количество и срок поставки.',
    fields,
    fieldSpecs: [
      { label: fields[0], type: 'text', required: true },
      { label: fields[1], type: 'number', integer: true, min: 1, required: true },
      { label: fields[2], type: 'date', required: true },
    ],
  }
}

export function completeSupplyDestination(template?: ChatTemplate | null): 'Эксплуатация' | null {
  if (!template || !template.answers || template.missingFields.length || Object.keys(template.errors ?? {}).length) return null
  if (!/снабжени|закуп|заказ|пополн|поставк|приобретени/iu.test(template.title + ' ' + template.description)) return null
  if (/компьютер|ноутбук|принтер|картридж|тонер|клавиатур|сетево|программн|лицензи/iu.test(template.title)) return null
  const specs = fieldSpecsFor(template)
  const required = specs.filter(f => f.required !== false && template.answers?.[f.label])
  if (!required.some(f => f.type === 'date') || !required.some(f => f.type === 'number' && Number.isSafeInteger(Number(template.answers?.[f.label])) && Number(template.answers?.[f.label]) > 0) ||
      !required.some(f => ['text','textarea','select','multiselect'].includes(f.type) && /вид|тип|характеристик|спецификац|модель|размер/iu.test(f.label))) return null
  const validated = validateFormFields(template,template.answers)
  return validated.missingFields.length || Object.keys(validated.errors).length ? null : 'Эксплуатация'
}
