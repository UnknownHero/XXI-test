import { matchingCard } from '../typed-turn.ts'
import { extractFormFields } from '../field-schema.ts'
import { isSupplyRequest } from '../supply-intake.ts'
import type { ChatTemplate } from '../knowledge-client.ts'

// Локальный детерминированный имитатор ИИ. Словарь и черновики меняются здесь.
export { routes } from '../domain/ticket.ts'
export type { Route, Responder } from '../domain/ticket.ts'
import type { Recipient } from '../domain/dispatch.ts'
export type SubmittedTemplate = { title: string; fields: string[]; missingFields: string[] }
const rules = [
  {
    route: 'ИТ',
    clue: /(?<![а-яa-z0-9])(?:ибп(?![а-яa-z0-9])|экран|принтер|печат|картридж|тонер|фотобарабан|доступ|лицензи|сканер|компьютер|ноутбук|монитор|интернет|wi[ -]?fi|вай[ -]?фай|сети|сеть|сетев|\bcrm\b|\bapi\b|1с|мис(?:[^а-я]|$)|\b1c\b|программ|парол|сайт|сервер|терминал|телефон|мышк|клавиатур|завис)/iu,
    reply:
      'Предлагаю передать обращение ИТ-службе. Специалист проверит оборудование или доступ к системе.',
  },
  {
    route: 'Эксплуатация',
    clue: /(?<![а-яa-z0-9])(?:кран|раковин|вод[ауыо]|теч[ьиёе]|протек|протеч|прорыв|труб|ламп|свет|потолок|двер|замок|розетк|электрич|кондиционер|отоплен|батаре|туалет|канализац|стул|мебел|перегор|вентиляц|уборк|окно|сантех)/iu,
    reply:
      'Предлагаю передать обращение службе эксплуатации. Специалист проверит помещение или инженерную систему.',
  },
] as const

// The fixture has no semantic risk classifier. Never infer a routine handoff from
// a completed order when the same conversation flags an incident or mixed work.
export function requiresManualReview(text: string) {
  return (
    /опасност|опасно|угроз|задымлен|пожар|искрит|травм|пострада|авари|риск для|нужно согласован|требуется согласован/iu.test(
      text,
    ) ||
    (rules.some((rule) => rule.clue.test(text)) && /шприц/iu.test(text))
  )
}

// A saved template can outlive a change of topic. Require evidence in the current turn.
export function continuesSupplyOrder(
  text: string,
  card: Pick<ChatTemplate, 'id' | 'fields' | 'fieldSpecs'>,
) {
  if (
    card.id !== 'syringes' ||
    rules.some((rule) => rule.clue.test(text)) ||
    (isSupplyRequest(text) && !/шприц/iu.test(text)) ||
    /отмен|вместо|ошибся|ошиблась|не нуж(?:ны|ен|на|но)|не надо|не (?:заказыва|присыла|отправля)|не (?:про )?шприц|друг(?:ой|ая) (?:вопрос|запрос|заявка)/iu.test(
      text,
    )
  )
    return false
  const fields = extractFormFields(card, text)
  return (
    /шприц/iu.test(text) ||
    /^\d+(?:[.,]\d+)?$/u.test(text.trim()) ||
    Object.keys(fields.answers).length > 0 ||
    Object.keys(fields.errors).length > 0
  )
}

export const bundledSyringes = {
  id: 'syringes',
  fields: ['К какой дате нужны', 'Вид шприцев', 'Количество'],
}

type PublishedCard = { id: string; title: string; fields: string[] }

function fieldProvided(field: string, text: string) {
  const lower = field.toLocaleLowerCase('ru')
  const labelled = text
    .toLocaleLowerCase('ru')
    .split('\n')
    .some((line) => {
      const start = line.trim().replace(/^уточнение:\s*/u, '')
      return start.startsWith(lower) && /^\s*[:—–-]\s*\S/u.test(start.slice(lower.length))
    })
  if (labelled) return true
  if (/вид|объ[её]м|тип шприц/u.test(lower))
    return /\d+(?:[.,]\d+)?\s*мл|инсулинов|(?:двух|тр[её]х)компонент|туберкулинов|(?:вид|объ[её]м)[^\n]{0,20}(?:неизвест|не знаю)/iu.test(
      text,
    )
  if (/количеств/u.test(lower))
    return /\d+\s*(?:шт|шприц|упаков)|количеств[оа]\s*[:—-]?\s*(?:\d+|неизвест|не знаю)/iu.test(
      text,
    )
  if (/дат|срок/u.test(lower))
    return /сегодня|завтра|к\s+(?:понедельнику|вторнику|среде|четвергу|пятнице|субботе|воскресенью)|\d{1,2}[./]\d{1,2}|\d{1,2}\s+(?:январ|феврал|март|апрел|мая|июн|июл|август|сентябр|октябр|ноябр|декабр)|дат[ау][^\n]{0,20}(?:неизвест|не знаю)/iu.test(
      text,
    )
  return false
}

export function suggest(
  text: string,
  template?: SubmittedTemplate,
  catalogue: PublishedCard[] = [],
) {
  function decision(recipient: Recipient, reply: string, reason: string) {
    return { ...recipient, reply, reason, needsReview: recipient.responder !== 'service' }
  }
  if (
    /уточнение:\s*(?:не знаю|неизвестно|подробностей нет|нет (?:сведений|подробностей)|затрудняюсь ответить)[.!]?\s*$/iu.test(
      text,
    )
  )
    return decision(
      { route: 'Уточнение', responder: 'dispatcher' },
      'Автор сообщил, что дополнительных сведений нет. Определите дальнейшие действия.',
      'Дополнительные факты недоступны автору.',
    )
  if (requiresManualReview(text))
    return decision(
      { route: 'Уточнение', responder: 'dispatcher' },
      'Проверьте риски и порядок исполнения.',
      'Требуется ручная оценка ситуации.',
    )
  const normalized = text.toLocaleLowerCase('ru')
  const syringes = /шприц/u.test(normalized)
  const selected = catalogue.find((c) => c.title === template?.title)
  const published = matchingCard(catalogue, text, selected?.id)
  const fields =
    published?.fields ??
    template?.fields ??
    (syringes ? ['Вид шприцев', 'Количество', 'К какой дате нужны'] : undefined)
  if (fields) {
    const gathered = new Set(template?.fields.filter((f) => !template.missingFields.includes(f)))
    // Without a catalogue the fixture still knows the bundled syringe fields.
    // Use their typed extraction rather than accepting a date/quantity by shape.
    const bundled =
      !published && !template && syringes
        ? extractFormFields(bundledSyringes, text.replace(/^Уточнение: /gmu, ''))
        : null
    const missing = fields.filter((f) =>
      bundled ? bundled.missingFields.includes(f) : !gathered.has(f) && !fieldProvided(f, text),
    )
    if (missing.length)
      return decision(
        { route: 'Уточнение', responder: 'applicant' },
        'Уточните, пожалуйста: ' + missing.join(', ') + '.',
        'Не заполнены обязательные сведения заявки.',
      )
  }
  const matches = rules.filter((rule) => rule.clue.test(text))
  const supply =
    /(?:бахил|перчатк|салфетк|бинт|шприц|канцтовар|хозтовар|медицинск[а-яё]*\s+расходник|инвентар(?:ь|я|ю|ем)(?![а-яё]))/iu.test(
      text,
    )
  const generalSupply =
    /расходник|расходн[а-яё]*\s+материал|доставк|поставк|пополн[а-яё]*\s+запас|бумаг/iu.test(text)
  if ((supply || (matches.length === 0 && generalSupply)) && !matches.includes(rules[1]))
    matches.push(rules[1])
  if (
    /(?:бухгалтер|зарплат|согласовани[ея] договора|согласу[а-яё]*.{0,30}договор|оплат[а-яё]* сч[её]т|согласу[а-яё]* отпуск)/iu.test(
      text,
    ) &&
    !matches.length
  )
    return decision(
      { route: 'Уточнение', responder: 'dispatcher' },
      'Определите ответственное подразделение.',
      'Кадровое, договорное или финансовое решение выходит за полномочия ИТ и эксплуатации.',
    )
  if (matches.length === 1)
    return decision(
      { route: matches[0].route, responder: 'service' },
      (supply || generalSupply) && matches[0].route === 'Эксплуатация'
        ? 'Пополнение запасов и внутреннюю доставку выполняет служба эксплуатации.'
        : matches[0].reply,
      'Определена ответственная служба.',
    )
  if (matches.length > 1 || fields)
    return decision(
      { route: 'Уточнение', responder: 'dispatcher' },
      matches.length > 1
        ? 'Определите ответственную службу и порядок исполнения.'
        : 'Определите ответственную службу.',
      matches.length > 1
        ? 'В заявке одновременно указаны работы ИТ и эксплуатации.'
        : 'Для описанной работы не определена ответственная служба.',
    )
  return decision(
    { route: 'Уточнение', responder: 'applicant' },
    'Уточните, пожалуйста, что произошло и где нужна помощь.',
    'Не хватает описания потребности.',
  )
}
