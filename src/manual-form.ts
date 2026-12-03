import {matchingCard} from './typed-turn'
import { extractFormFields, validateFormFields, fieldAnswersText } from './field-schema'
import { createHash } from 'node:crypto'
import { clarify, EngineError, requireActor, ticketDetail } from './engine/api'
import { getDb, remember, transaction } from './engine/db'
import { getChat } from './chat'
import { listPublishedKnowledge, type KnowledgeCard } from './knowledge-client'
import { takeOverChat, takeOverTicket } from './manual'

export type FormTarget = { kind: 'chat' | 'ticket'; id: string }
type FormCard = Pick<KnowledgeCard, 'id' | 'title' | 'fields' | 'fieldSpecs' | 'version'>
export type ManualFormOptions = {
  revision: string
  cards: FormCard[]
  preferredTemplateId: string | null
  initialErrors: Record<string, string>
  initialAnswers: Record<string, string>
  providedFields: string[]
  catalogError: string | null
}
type FormInput = {
  requestId: string
  revision: string
  templateId: string | null
  templateVersion: number | null
  answers: Record<string, string | string[] | number>
  text: string
}
const conflict = (message: string) => new EngineError(409, message)

function targetState(actorId: string, target: FormTarget, readSupplement = false) {
  const actor = requireActor(actorId)
  if (actor.role !== 'admin')
    throw new EngineError(403, 'Ручную форму в этом обращении заполняет автор.')
  if (
    !target ||
    !['chat', 'ticket'].includes(target.kind) ||
    typeof target.id !== 'string' ||
    !target.id
  )
    throw new EngineError(400, 'Не указано обращение.')
  if (target.kind === 'chat') {
    const chat = getChat(actorId, target.id)
    if (chat.closed) throw conflict('Диалог уже передан. Откройте карточку заявки.')
    return {
      revision: 'chat:' + target.id,
      template: chat.template,
      text: chat.messages
        .filter((m) => m.role === 'user')
        .map((m) => m.text)
        .join('\n'),
    }
  }
  const ticket = ticketDetail(actorId, target.id)
  if (ticket.author !== actorId)
    throw new EngineError(403, 'Только автор может заполнить форму заявки.')
  if (readSupplement && ticket.currentQuestion && ['delivered', 'in_progress'].includes(ticket.status)) {
    return { revision: 'supplement:' + ticket.history.filter(h => h.status === 'question_sent').length, template: ticket.template, text: ticket.text }
  }
  if (!['registered', 'requested_info'].includes(ticket.status))
    throw conflict('На этом этапе заполнение формы уже завершено.')
  const lastQuestion =
    ticket.status === 'requested_info'
      ? getDb()
          .prepare(
            "SELECT MAX(sequence) AS n FROM ticket_history WHERE ticketId=? AND status IN ('question_sent','requested_info')",
          )
          .get(target.id)?.n
      : 0
  return {
    revision: ticket.status + ':' + String(lastQuestion ?? 0),
    template: null,
    text: ticket.text,
  }
}

function collected(card: FormCard, state: ReturnType<typeof targetState>) {
  const extracted = extractFormFields(card, state.text)
  const prior = state.template?.id === card.id ? state.template : null
  const values = { ...extracted.answers, ...prior?.answers }
  const result = validateFormFields(card, values)
  const errors = { ...extracted.errors, ...prior?.errors, ...result.errors }
  // A validated current value overrides an outdated error from an older turn.
  for (const key of Object.keys(result.answers)) {
    if (prior?.errors && Object.hasOwn(prior.errors, key)) delete result.answers[key]
    else delete errors[key]
  }
  return { answers: result.answers, errors }
}

type PartialDraft = {
  cardId: string
  version: number
  answers: Record<string, string>
  errors: Record<string, string>
}
function draftStore() {
  const db = getDb()
  db.exec(`CREATE TABLE IF NOT EXISTS manual_form_partial(
    actor TEXT NOT NULL,kind TEXT NOT NULL,target TEXT NOT NULL,revision TEXT NOT NULL,body TEXT NOT NULL,
    PRIMARY KEY(actor,kind,target))`)
  return db
}
function partialDraft(actor: string, target: FormTarget, revision: string): PartialDraft | null {
  const row = draftStore()
    .prepare(
      'SELECT body FROM manual_form_partial WHERE actor=? AND kind=? AND target=? AND revision=?',
    )
    .get(actor, target.kind, target.id, revision)
  return row ? (JSON.parse(String(row.body)) as PartialDraft) : null
}
function partialValues(
  card: FormCard,
  state: ReturnType<typeof targetState>,
  draft: PartialDraft | null,
) {
  const known = collected(card, state)
  if (draft?.cardId !== card.id || draft.version !== card.version) return known
  const answers = { ...known.answers, ...draft.answers }
  const errors = { ...known.errors, ...draft.errors }
  for (const field of Object.keys(draft.errors)) delete answers[field]
  for (const field of Object.keys(draft.answers)) delete errors[field]
  return { answers, errors }
}
function preferred(cards: FormCard[], state: ReturnType<typeof targetState>) {
  return matchingCard(cards,state.text,state.template?.id) ?? null
}
export async function manualFormOptions(
  actorId: string,
  target: FormTarget,
): Promise<ManualFormOptions> {
  targetState(actorId, target, true)
  let catalogError: string | null = null
  let cards: FormCard[] = []
  try {
    cards = (await listPublishedKnowledge()).map(({ id, title, fields, fieldSpecs, version }) => ({
      id,
      title,
      fields,
      fieldSpecs,
      version,
    }))
  } catch {
    catalogError = 'Каталог шаблонов временно недоступен. Можно отправить общую форму.'
  }
  const state = targetState(actorId, target, true)
  const draft = partialDraft(actorId, target, state.revision)
  const selected =
    cards.find((c) => c.id === draft?.cardId && c.version === draft.version) ??
    preferred(cards, state)
  const partial = selected ? partialValues(selected, state, draft) : { answers: {}, errors: {} }
  return {
    revision: state.revision,
    cards,
    preferredTemplateId: selected?.id ?? null,
    initialAnswers: partial.answers,
    initialErrors: partial.errors,
    providedFields: Object.keys(partial.answers),
    catalogError,
  }
}

function validated(value: unknown): FormInput {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new EngineError(400, 'Проверьте поля формы.')
  const p = value as FormInput
  if (
    typeof p.requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,120}$/u.test(p.requestId) ||
    typeof p.revision !== 'string' ||
    !p.revision ||
    p.revision.length > 250 ||
    typeof p.text !== 'string' ||
    p.text.length > 4000 ||
    !p.answers ||
    typeof p.answers !== 'object' ||
    Array.isArray(p.answers) ||
    Object.keys(p.answers).length > 12 ||
    !Object.entries(p.answers).every(
      ([f, v]) =>
        f.length > 0 &&
        f.length <= 100 &&
        ((typeof v === 'string' && v.length <= 2000) ||
          (typeof v === 'number' && Number.isFinite(v)) ||
          (Array.isArray(v) &&
            v.length <= 40 &&
            v.every((x) => typeof x === 'string' && x.length <= 100))),
    ) ||
    (p.templateId !== null &&
      (typeof p.templateId !== 'string' ||
        p.templateId.length > 81 ||
        !Number.isSafeInteger(p.templateVersion) ||
        Number(p.templateVersion) < 1)) ||
    (p.templateId === null && (p.templateVersion !== null || Object.keys(p.answers).length))
  )
    throw new EngineError(400, 'Проверьте поля формы.')
  return {
    ...p,
    text: p.text.trim(),
    answers: Object.fromEntries(
      Object.entries(p.answers)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]),
    ),
  }
}
function receipt(actor: string, key: string, hash: string) {
  const db = getDb()
  db.exec(`CREATE TABLE IF NOT EXISTS manual_form_receipts(
    actor TEXT NOT NULL,request_id TEXT NOT NULL,hash TEXT NOT NULL,ticket_id TEXT NOT NULL REFERENCES tickets(id),
    PRIMARY KEY(actor,request_id))`)
  const row = db
    .prepare('SELECT hash,ticket_id FROM manual_form_receipts WHERE actor=? AND request_id=?')
    .get(actor, key)
  if (!row) return null
  if (row.hash !== hash) throw conflict('Идентификатор уже использован для другой формы.')
  return ticketDetail(actor, String(row.ticket_id))
}

export async function submitManualForm(actorId: string, target: FormTarget, value: unknown) {
  requireActor(actorId)
  const p = validated(value)
  const hash = createHash('sha256')
    .update(
      JSON.stringify([
        target.kind,
        target.id,
        p.revision,
        p.templateId,
        p.templateVersion,
        p.answers,
        p.text,
      ]),
    )
    .digest('hex')
  const replay = receipt(actorId, p.requestId, hash)
  if (replay) return replay
  targetState(actorId, target)
  const card =
    p.templateId !== null
      ? (await listPublishedKnowledge()).find((c) => c.id === p.templateId)
      : null
  if (p.templateId !== null && (!card || card.version !== p.templateVersion))
    throw conflict('Опубликованная версия шаблона изменилась. Обновите список форм.')
  const completed = transaction(() => {
    const duplicate = receipt(actorId, p.requestId, hash)
    if (duplicate) return duplicate
    const state = targetState(actorId, target)
    if (state.revision !== p.revision)
      throw conflict('Состояние обращения изменилось. Откройте актуальную форму.')
    const parts: string[] = []
    if (card) {
      if (Object.keys(p.answers).some((k) => !card.fields.includes(k)))
        throw new EngineError(400, 'В форме есть неизвестное поле.')
      const known = partialValues(card, state, partialDraft(actorId, target, state.revision))
      const merged: Record<string, unknown> = { ...known.answers }
      for (const [field, value] of Object.entries(p.answers)) {
        if (value !== '' || !Object.hasOwn(merged, field)) merged[field] = value
      }
      const checked = validateFormFields(card, merged)
      const invalid = Object.entries(checked.errors)[0]
      if (invalid || checked.missingFields.length) {
        const errors = { ...known.errors, ...checked.errors }
        for (const label of Object.keys(checked.answers)) delete errors[label]
        const draft: PartialDraft = {
          cardId: card.id,
          version: card.version,
          answers: checked.answers,
          errors,
        }
        draftStore()
          .prepare(
            `INSERT INTO manual_form_partial VALUES(?,?,?,?,?)
          ON CONFLICT(actor,kind,target) DO UPDATE SET revision=excluded.revision,body=excluded.body`,
          )
          .run(actorId, target.kind, target.id, state.revision, JSON.stringify(draft))
        const label = invalid?.[0] ?? checked.missingFields[0]
        return {
          validationError: errors[label]
            ? 'Поле «' + label + '»: ' + errors[label]
            : 'Заполните поле «' + label + '».',
        }
      }
      parts.push(card.title, fieldAnswersText(card, checked.answers))
    }
    if (p.text) parts.push(p.text)
    const body = parts.join('\n')
    if (
      !body ||
      body.length >
        (target.kind === 'ticket' && state.revision.startsWith('requested_info:') ? 2000 : 4000)
    )
      throw new EngineError(400, 'Проверьте длину описания формы.')
    const db = getDb()
    let ticket
    if (target.kind === 'chat') {
      db.prepare("INSERT INTO chat_messages(chat_id,role,text) VALUES(?,'user',?)").run(
        target.id,
        body,
      )
      ticket = takeOverChat(actorId, target.id)
    } else if (state.revision.startsWith('requested_info:')) {
      db.prepare('UPDATE tickets SET manual=1,leaseToken=NULL,leaseUntil=0 WHERE id=?').run(
        target.id,
      )
      ticket = clarify(actorId, target.id, body)
    } else {
      const updated = state.text + '\nДополнительные сведения:\n' + body
      if (updated.length > 8000)
        throw new EngineError(400, 'Общее описание превышает 8000 символов.')
      db.prepare('UPDATE tickets SET text=? WHERE id=?').run(updated, target.id)
      remember(target.id, 'author_replied', 'Автор дополнил заявку вручную.', null, null, {
        speaker: 'applicant',
        text: body,
      })
      ticket = takeOverTicket(actorId, target.id)
    }
    db.prepare(
      'INSERT INTO manual_form_receipts(actor,request_id,hash,ticket_id) VALUES(?,?,?,?)',
    ).run(actorId, p.requestId, hash, ticket.id)
    draftStore()
      .prepare('DELETE FROM manual_form_partial WHERE actor=? AND kind=? AND target=?')
      .run(actorId, target.kind, target.id)
    return ticket
  })
  if ('validationError' in completed) throw new EngineError(400, completed.validationError)
  return completed
}
