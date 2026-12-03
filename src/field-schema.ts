export type FieldSpec = {
  label: string
  type: 'text' | 'textarea' | 'number' | 'date' | 'select' | 'multiselect'
  options?: string[]
  min?: number
  max?: number
  required?: boolean
  integer?: boolean
}
export type FormSchema = { id?: string; fields: string[]; fieldSpecs?: FieldSpec[] }
export type FieldResult = {
  answers: Record<string, string>
  missingFields: string[]
  errors: Record<string, string>
}
const kinds = ['text', 'textarea', 'number', 'date', 'select', 'multiselect']
const own = (o: object, k: string) => Object.hasOwn(o, k)
const oneLine = (s: unknown): s is string =>
  typeof s === 'string' && !!s.trim() && s.length <= 100 && !/[\x00-\x1f\x7f]/u.test(s)
const blank = (v: unknown) =>
  v == null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length)

export function normalizeFieldSpecs(
  fields: string[],
  value: unknown,
  previous: FieldSpec[] = [],
): FieldSpec[] {
  if (value === undefined)
    return fields.map((label) => previous.find((f) => f.label === label) ?? { label, type: 'text' })
  if (!Array.isArray(value) || value.length !== fields.length)
    throw Error('Для каждого поля укажите его тип.')
  return value.map((s, i) => {
    const label = fields[i]
    const bad = (reason: string) => {
      throw Error('Поле «' + label + '»: ' + reason + '.')
    }
    if (!s || typeof s !== 'object' || s.label !== label || !kinds.includes(s.type))
      bad('неверное название или тип')
    if (
      Object.keys(s).some(
        (k) => !['label', 'type', 'options', 'min', 'max', 'required', 'integer'].includes(k),
      )
    )
      bad('неизвестный параметр')
    if (s.required !== undefined && typeof s.required !== 'boolean')
      bad('неверный признак обязательности')
    const result: FieldSpec = { label, type: s.type }
    if (s.required !== undefined) result.required = s.required
    if (s.type === 'select' || s.type === 'multiselect') {
      if (
        !Array.isArray(s.options) ||
        !s.options.length ||
        s.options.length > 40 ||
        !s.options.every(oneLine)
      )
        bad('укажите от 1 до 40 вариантов')
      const options: string[] = s.options.map((x: string) => x.trim())
      if (new Set(options.map((x) => x.toLocaleLowerCase('ru'))).size !== options.length)
        bad('варианты повторяются')
      result.options = options
    } else if (s.options !== undefined) bad('варианты допустимы только для поля выбора')
    if (s.type === 'number') {
      for (const key of ['min', 'max'] as const) {
        if (s[key] !== undefined) {
          if (typeof s[key] !== 'number' || !Number.isFinite(s[key]))
            bad('неверная числовая граница')
          result[key] = s[key]
        }
      }
      if (s.min !== undefined && s.max !== undefined && s.min > s.max)
        bad('минимум больше максимума')
      if (s.integer !== undefined) {
        if (typeof s.integer !== 'boolean') bad('неверный признак целого числа')
        result.integer = s.integer
      }
    } else if (s.min !== undefined || s.max !== undefined || s.integer !== undefined)
      bad('числовые ограничения допустимы только для числа')
    return result
  })
}
export function fieldSpecsFor(card: FormSchema): FieldSpec[] {
  const legacySeed: FieldSpec[] = [
    { label: 'К какой дате нужны', type: 'date' },
    { label: 'Вид шприцев', type: 'text' },
    { label: 'Количество', type: 'number', integer: true, min: 1 },
  ]
  const seed =
    card.id === 'syringes' &&
    card.fields.length === legacySeed.length &&
    card.fields.every((label, i) => label === legacySeed[i].label)
  return normalizeFieldSpecs(card.fields, card.fieldSpecs, seed ? legacySeed : [])
}
const months = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
]
function calendar(value: string, now: Date): string | undefined {
  const local = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
  const relative = ['сегодня', 'завтра', 'послезавтра'].indexOf(value.toLocaleLowerCase('ru'))
  if (relative >= 0)
    return new Date(Date.parse(local + 'T00:00:00Z') + relative * 86400000)
      .toISOString()
      .slice(0, 10)
  const weekday =
    /^(?:к|в|на|до|ко)\s+(?:(следующ[а-яё]+)\s+)?(воскресен|понедельник|вторник|сред|четверг|пятниц|суббот)[а-яё]*$/iu.exec(
      value,
    )
  if (weekday) {
    const days = ['воскресен', 'понедельник', 'вторник', 'сред', 'четверг', 'пятниц', 'суббот']
    const start = Date.parse(local + 'T00:00:00Z')
    const offset = (days.indexOf(weekday[2].toLowerCase()) - new Date(start).getUTCDay() + 7) % 7
    return new Date(start + (offset || (weekday[1] ? 7 : 0)) * 86400000).toISOString().slice(0, 10)
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value)
  const digits = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?$/u.exec(value)
  const word = /^(\d{1,2})\s+([а-яё]+)(?:\s+(\d{4})(?:\s*г\.?)?)?$/iu.exec(value)
  const year = Number(iso?.[1] ?? digits?.[3] ?? word?.[3] ?? local.slice(0, 4))
  const day = Number(iso?.[3] ?? digits?.[1] ?? word?.[1])
  const month = Number(
    iso?.[2] ?? digits?.[2] ?? months.indexOf(word?.[2]?.toLowerCase() ?? '') + 1,
  )
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || !(day >= 1 && day <= 31)) return
  const d = new Date(Date.UTC(year, month - 1, day))
  if (d.getUTCMonth() === month - 1) return d.toISOString().slice(0, 10)
}
function canonical(field: FieldSpec, raw: unknown, now: Date, syringe: boolean): string {
  const fail = (reason: string): never => {
    throw Error(reason)
  }
  if (field.type === 'multiselect') {
    let list = raw
    if (typeof raw === 'string') {
      if (raw.trim().startsWith('[')) {
        try {
          list = JSON.parse(raw)
        } catch {
          return fail('Выберите значения из списка.')
        }
      } else
        list = field.options?.includes(raw.trim())
          ? [raw.trim()]
          : raw.split(/[,;\n]/u).map((s) => s.trim())
    }
    if (
      !Array.isArray(list) ||
      !list.length ||
      !list.every((s) => typeof s === 'string' && field.options?.includes(s))
    )
      return fail('Выберите значения из списка.')
    return JSON.stringify(field.options!.filter((o) => list.includes(o)))
  }
  if (typeof raw !== 'string' && !(typeof raw === 'number' && field.type === 'number'))
    return fail('Неверный формат значения.')
  const s = String(raw).trim()
  if (!s || s.length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(s))
    return fail('Укажите значение длиной до 2000 знаков.')
  if (field.type === 'text' && /[\r\n]/u.test(s)) return fail('Введите одну строку.')
  if (field.type === 'date')
    return calendar(s, now) ?? fail('Укажите существующую календарную дату.')
  if (field.type === 'select' && !field.options?.includes(s))
    return fail('Выберите значение из списка.')
  if (field.type === 'number') {
    const value = (
      syringe && field.label === 'Количество'
        ? s.replace(/\s*(?:шт\.?|штук(?:а|и)?|шприц(?:а|ев|ы)?)$/iu, '')
        : s
    )
      .trim()
      .replace(/^−/u, '-')
      .replace(',', '.')
    if (!/^[+-]?\d+(?:\.\d+)?$/u.test(value)) return fail('Введите число.')
    const n = Number(value)
    if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER)
      return fail('Число слишком велико.')
    if (field.integer && !Number.isSafeInteger(n)) return fail('Введите целое число.')
    if (field.min !== undefined && n < field.min)
      return fail('Минимальное значение — ' + field.min + '.')
    if (field.max !== undefined && n > field.max)
      return fail('Максимальное значение — ' + field.max + '.')
    return String(n)
  }
  return s
}
export function validateFormFields(
  card: FormSchema,
  values: Record<string, unknown>,
  now = new Date(),
): FieldResult {
  const answers: Record<string, string> = Object.create(null),
    errors: Record<string, string> = Object.create(null)
  const missingFields: string[] = []
  for (const field of fieldSpecsFor(card)) {
    const v = own(values, field.label) ? values[field.label] : null
    if (
      blank(v) ||
      (field.type === 'multiselect' && typeof v === 'string' && /^\[\s*\]$/u.test(v.trim()))
    ) {
      if (field.required !== false) missingFields.push(field.label)
      continue
    }
    try {
      answers[field.label] = canonical(field, v, now, card.id === 'syringes')
    } catch (e) {
      errors[field.label] = e instanceof Error ? e.message : 'Неверное значение.'
      missingFields.push(field.label)
    }
  }
  for (const key of Object.keys(values))
    if (!card.fields.includes(key)) errors[key] = 'Неизвестное поле.'
  return { answers, missingFields, errors }
}
const syringePatterns: Record<string, RegExp> = {
  'Вид шприцев':
    /(?:стандартн|обычн|инсулинов|тр[её]хкомпонентн|двухкомпонентн|стерильн|одноразов)[а-яё]*(?:[ \t]+(?:стандартн|обычн|инсулинов|тр[её]хкомпонентн|двухкомпонентн|стерильн|одноразов)[а-яё]*)*(?:\s*[, ]\s*\d+(?:[,.]\d+)?\s*мл)?|\d+(?:[,.]\d+)?\s*мл/giu,
  Количество:
    /(?<![\d.,−-])([−+-]?\d+(?:[.,]\d+)?)\s*(?:(?:стандартн|обычн|инсулинов|тр[её]хкомпонентн|двухкомпонентн|стерильн|одноразов)[а-яё]*\s+)*(?:штук[аи]?|шт\.?|упаков[а-яё]*|шприц(?:а|ев|ы)?)/giu,
  'К какой дате нужны':
    /(?:(?:к|в|на|до|ко)\s+(?:следующ[а-яё]+\s+)?(?:воскресен|понедельник|вторник|сред|четверг|пятниц|суббот)[а-яё]*|послезавтра|сегодня|завтра|\d{4}-\d{2}-\d{2}|(?<!\d)\d{1,2}[./]\d{1,2}(?:[./]\d{4})?(?!\d|\s*(?:мл|см|мм))|\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s+\d{4})?)/giu,
}
export function extractFormFields(card: FormSchema, text: string, now = new Date()): FieldResult {
  const raw: Record<string, string> = Object.create(null)
  for (const field of fieldSpecsFor(card)) {
    const lines = text.split(/\r?\n/u)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (
        line.trimStart().toLocaleLowerCase('ru').startsWith(field.label.toLocaleLowerCase('ru'))
      ) {
        const tail = line.trimStart().slice(field.label.length)
        const labelled =
          /^\s*(?:[:—–]\s*|-\s+)(\S.*)$/u.exec(tail) ??
          (field.type === 'number' ? /^\s+([+−-]?\d.*)$/u.exec(tail) : null)
        if (labelled) {
          let value = labelled[1]
          while (field.type === 'textarea' && lines[i + 1]?.startsWith('  '))
            value += '\n' + lines[++i].slice(2)
          raw[field.label] = value
          continue
        }
      }
      if (card.id !== 'syringes') {
        if (field.type === 'date' && /срок|дат|когда/iu.test(field.label)) {
          const date = [...line.matchAll(syringePatterns['К какой дате нужны'])].at(-1)
          if (date) raw[field.label] = date[0]
        }
        if (field.type === 'number' && /количеств/iu.test(field.label)) {
          const amount = /(?:^|[^\d.,−-])([−+-]?\d+(?:[.,]\d+)?)\s*(?:шт(?:ук[аи]?)?\.?|пар(?:ы|а)?|единиц[а-яё]*|упаков[а-яё]*)/iu.exec(line)
          if (amount) raw[field.label] = amount[1]
        }
        if (field.type === 'text' && /вид|тип|характеристик|спецификац/iu.test(field.label)) {
          const explicit = /(?:тип|вид|характеристики|модель)\s*[:—–]\s*([^,;.\n]+)/iu.exec(line)
          if (explicit) raw[field.label] = explicit[1].trim()
          else {
            const syringeType = [...line.matchAll(syringePatterns['Вид шприцев'])].at(-1)
            const spec = /(?:канцелярск|хирургическ|перевязочн|маникюрн|медицинск|универсальн|стерильн|одноразов|нержавеющ)[а-яё]*(?:[ \t]*,?[ \t]*\d+(?:[.,]\d+)?[ \t]*(?:см|мм))?/iu.exec(line)
            if (spec || syringeType) raw[field.label] = (spec || syringeType)![0]
          }
        }
      }
      if (card.id === 'syringes' && own(syringePatterns, field.label)) {
        const match = [...line.matchAll(syringePatterns[field.label])].at(-1)
        if (match)
          raw[field.label] =
            field.label === 'Количество' && !/упаков/iu.test(match[0]) ? match[1] : match[0]
      }
    }
  }
  return validateFormFields(card, raw, now)
}
export function fieldAnswersText(card: FormSchema, answers: Record<string, string>): string {
  return fieldSpecsFor(card)
    .filter((f) => own(answers, f.label))
    .map((f) => {
      const v = answers[f.label]
      const multi = f.type === 'multiselect' ? (JSON.parse(v) as string[]) : null
      const shown = multi && multi.every((x) => !/[;,]/u.test(x)) ? multi.join('; ') : v
      return f.label + ' — ' + shown.replace(/\r?\n/gu, '\n  ')
    })
    .join('\n')
}
