import { chatTurns } from './infrastructure/sqlite/repositories/chat-turns.ts'
import { forms } from './infrastructure/sqlite/repositories/forms.ts'
import { parseManualForm } from './features/intake/manual-form-input'
import type { ChatTemplate } from './domain/knowledge.ts'
import { readSnapshot } from './infrastructure/sqlite/connection.ts'
import {
  extractFormFields,
  validateFormFields,
  fieldAnswersText,
  fieldSpecsFor,
} from './field-schema'
import { createHash } from 'node:crypto'
import { clarify, EngineError, requireActor, ticketDetail } from './engine/api'
import { remember, transaction } from './engine/db'
import { getChat } from './chat'
import { automaticQuestion, legacyQuestion, recoverLegacyForm } from './typed-details.ts'
import { takeOverChat, takeOverTicket } from './manual'

import type { FormTarget, FormCard, ManualFormOptions, PartialDraft } from './domain/forms.ts'
export type { FormTarget, ManualFormOptions } from './domain/forms.ts'
const conflict = (message: string) => new EngineError(409, message)

type Legacy = ReturnType<typeof legacyQuestion>
function formState(
  base: string,
  template: ChatTemplate | null,
  text: string,
  question: Legacy = null,
) {
  const form: FormCard | null = template && {
    id: template.id,
    title: template.title,
    fields: template.fields,
    fieldSpecs: fieldSpecsFor(template),
    version: template.version ?? null,
  }
  // Snapshots may have no publication version. Pin the schema and the values a
  // partial retry would inherit; an old chooser draft has no such revision.
  const revision = template
    ? base +
      ':' +
      createHash('sha256')
        .update(JSON.stringify(question ? [template, text, question.key] : [template, text]))
        .digest('hex')
    : base
  return { base, question, revision, form, template, text }
}

function requireAuthorRole(actorId: string) {
  if (requireActor(actorId).role !== 'admin')
    throw new EngineError(403, 'Ручную форму в этом обращении заполняет автор.')
}

function targetState(
  actorId: string,
  target: FormTarget,
  readSupplement = false,
  beforeMessage?: string,
) {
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
    const messages = chat.messages.filter((m) => m.role === 'user')
    if (beforeMessage !== undefined) {
      const last = messages.at(-1)
      if (last?.messageId !== beforeMessage || last.recipient !== 'agent')
        throw conflict('Состояние диалога изменилось.')
      messages.pop()
    }
    return formState('chat:' + target.id, chat.template, messages.map((m) => m.text).join('\n'))
  }
  const ticket = ticketDetail(actorId, target.id)
  if (ticket.author !== actorId)
    throw new EngineError(403, 'Только автор может заполнить форму заявки.')
  if (
    readSupplement &&
    ticket.currentQuestion &&
    ['delivered', 'in_progress'].includes(ticket.status)
  ) {
    return formState(
      'supplement:' + forms.questionRevision(target.id),
      ticket.template,
      ticket.text,
    )
  }
  if (!['registered', 'requested_info'].includes(ticket.status))
    throw conflict('На этом этапе заполнение формы уже завершено.')
  const lastQuestion = ticket.status === 'requested_info' ? forms.questionRevision(target.id) : 0
  const assigned = ticket.template?.assignedQuestion
  const dispatcherQuestion = ticket.status === 'requested_info' && !automaticQuestion(ticket)
  const needsQuestionPin = dispatcherQuestion || assigned !== undefined
  const template =
    !needsQuestionPin || (lastQuestion > 0 && assigned === lastQuestion) ? ticket.template : null
  const question = legacyQuestion(ticket)
  return formState(
    ticket.status + ':' + lastQuestion,
    question ? null : template,
    ticket.text,
    question,
  )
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
async function resolveLegacy(question: NonNullable<Legacy>) {
  return { key: question.key, template: await recoverLegacyForm(question) }
}
function offeredState(
  state: ReturnType<typeof targetState>,
  recovered: Awaited<ReturnType<typeof resolveLegacy>> | null,
) {
  if (!recovered) return state
  if (state.question?.key !== recovered.key)
    throw conflict('Вопрос изменился. Откройте актуальную форму.')
  return formState(state.base, recovered.template, state.text, state.question)
}

export async function manualFormOptions(
  actorId: string,
  target: FormTarget,
): Promise<ManualFormOptions> {
  const read = (recovered: Awaited<ReturnType<typeof resolveLegacy>> | null) =>
    readSnapshot(() => {
      requireAuthorRole(actorId)
      const state = offeredState(targetState(actorId, target, true), recovered)
      if (state.question && !recovered) return { question: state.question }
      const partial = state.form
        ? partialValues(state.form, state, forms.partial(actorId, target, state.revision))
        : { answers: {}, errors: {} }
      // An empty draft answer masks a collected optional value; it isn't a provided answer.
      const initialAnswers = Object.fromEntries(
        Object.entries(partial.answers).filter(([, v]) => v !== ''),
      )
      return {
        question: null,
        options: {
          revision: state.revision,
          form: state.form,
          initialAnswers,
          initialErrors: partial.errors,
          providedFields: Object.keys(initialAnswers),
        },
      }
    })
  const first = read(null)
  if (!first.question) return first.options
  return read(await resolveLegacy(first.question)).options!
}

function receipt(actor: string, key: string, hash: string) {
  const row = forms.receipt(actor, key)
  if (!row) return null
  if (row.hash !== hash) throw conflict('Идентификатор уже использован для другой формы.')
  return ticketDetail(actor, row.ticketId)
}

export async function submitManualForm(actorId: string, target: FormTarget, value: unknown) {
  requireAuthorRole(actorId)
  const p = parseManualForm(value)
  if (target.kind !== 'chat' && p.previousMessageId !== undefined)
    throw new EngineError(400, 'Идентификатор сообщения допустим только для диалога.')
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
        // Keep the deployed receipt hash unchanged when there is no preference.
        ...(p.requestedService == null ? [] : [p.requestedService]),
        ...(p.previousMessageId === undefined ? [] : [{ previousMessageId: p.previousMessageId }]),
      ]),
    )
    .digest('hex')
  // Exact receipts remain replayable without the catalogue, including older payloads.
  let recovered: Awaited<ReturnType<typeof resolveLegacy>> | null = null
  if (target.kind === 'ticket' && p.templateId !== null && !p.text) {
    const preflight = readSnapshot(() => {
      const prior = receipt(actorId, p.requestId, hash)
      return { prior, question: prior ? null : targetState(actorId, target).question }
    })
    if (preflight.prior) return preflight.prior
    if (preflight.question) recovered = await resolveLegacy(preflight.question)
  }
  const completed = transaction(() => {
    requireAuthorRole(actorId)
    const duplicate = receipt(actorId, p.requestId, hash)
    if (duplicate) return duplicate
    if (target.kind !== 'chat' && p.requestedService != null)
      throw new EngineError(400, 'Запросить отдел можно при передаче диалога.')
    if (p.templateId !== null && p.text)
      throw new EngineError(400, 'Отправьте либо текст, либо заполненную форму.')
    let state = offeredState(targetState(actorId, target), recovered)
    const reconcile =
      target.kind === 'chat' && state.revision !== p.revision && p.previousMessageId !== undefined
    // Reconstruct only the pre-say transcript, using the *current* schema.
    // The exact keyed body is checked below, before any changes can commit.
    if (reconcile) state = targetState(actorId, target, false, p.previousMessageId)
    const card = p.templateId === null ? null : state.form
    if (
      p.templateId !== null &&
      (!card || card.id !== p.templateId || card.version !== p.templateVersion)
    )
      throw conflict('Назначенная форма изменилась. Откройте актуальную форму.')
    // A catalogue digest pins a typed answer, not the right to reply in prose.
    // For prose only the still-current question event matters, even offline.
    const plainLegacy =
      state.question &&
      p.templateId === null &&
      p.revision.startsWith(state.base + ':') &&
      /^[0-9a-f]{64}$/.test(p.revision.slice(state.base.length + 1))
    if (state.revision !== p.revision && !plainLegacy)
      throw conflict('Состояние обращения изменилось. Откройте актуальную форму.')
    const parts: string[] = []
    if (card) {
      if (Object.keys(p.answers).some((k) => !card.fields.includes(k)))
        throw new EngineError(400, 'В форме есть неизвестное поле.')
      const known = partialValues(card, state, forms.partial(actorId, target, state.revision))
      const merged: Record<string, unknown> = { ...known.answers }
      const specs = fieldSpecsFor(card)
      for (const { label, required } of specs) {
        if (!Object.hasOwn(p.answers, label)) continue
        const value = p.answers[label]
        if (required === false || value !== '' || !Object.hasOwn(merged, label))
          merged[label] = value
      }
      const checked = validateFormFields(card, merged)
      const errors = { ...known.errors, ...checked.errors }
      for (const label of Object.keys(checked.answers)) delete errors[label]
      const draftAnswers = { ...checked.answers }
      for (const { label, required } of specs) {
        if (
          required === false &&
          Object.hasOwn(merged, label) &&
          !Object.hasOwn(checked.answers, label) &&
          !Object.hasOwn(checked.errors, label)
        ) {
          delete errors[label]
          // Keep the explicit clear across failed submissions and transcript re-extraction.
          draftAnswers[label] = ''
        }
      }
      const invalid = Object.entries(errors)[0]
      if (invalid || checked.missingFields.length) {
        if (reconcile) throw conflict('Не удалось сверить принятое сообщение с формой.')
        const draft: PartialDraft = {
          cardId: card.id,
          version: card.version,
          answers: draftAnswers,
          errors,
        }
        forms.savePartial(actorId, target, state.revision, draft)
        const label = invalid?.[0] ?? checked.missingFields[0]
        return {
          validationError: errors[label]
            ? 'Поле «' + label + '»: ' + errors[label]
            : 'Заполните поле «' + label + '».',
        }
      }
      forms.saveTemplate(target, { ...state.template!, ...checked })
      parts.push(card.title, fieldAnswersText(card, checked.answers))
    }
    if (p.text) parts.push(p.text)
    const body = parts.filter(Boolean).join('\n')
    if (
      (!body && !(target.kind === 'chat' && !card && state.text.trim())) ||
      body.length >
        (target.kind === 'ticket' && state.revision.startsWith('requested_info:') ? 2000 : 4000)
    )
      throw new EngineError(400, 'Проверьте длину описания формы.')
    let ticket
    if (target.kind === 'chat') {
      const previous =
        p.previousMessageId === undefined
          ? null
          : chatTurns.priorText(target.id, p.previousMessageId)
      if (previous !== null && previous !== body)
        throw conflict('С этим идентификатором уже принято другое сообщение.')
      if (!body && p.previousMessageId !== undefined)
        throw new EngineError(400, 'Для сверки сообщения нужен текст формы.')
      if (previous === null && body) forms.appendMessage(target.id, body, p.previousMessageId)
      ticket = takeOverChat(actorId, target.id, p.requestedService)
    } else if (state.revision.startsWith('requested_info:')) {
      forms.stopAnalysis(target.id)
      ticket = clarify(actorId, target.id, body)
    } else {
      const updated = state.text + '\nДополнительные сведения:\n' + body
      if (updated.length > 8000)
        throw new EngineError(400, 'Общее описание превышает 8000 символов.')
      forms.amend(target.id, updated)
      remember(target.id, 'author_replied', 'Автор дополнил заявку вручную.', null, null, {
        speaker: 'applicant',
        text: body,
        recipient: 'dispatcher',
        senderId: actorId,
      })
      ticket = takeOverTicket(actorId, target.id)
    }
    forms.complete(actorId, target, p.requestId, hash, ticket.id)
    return ticket
  })
  if ('validationError' in completed) throw new EngineError(400, completed.validationError)
  return completed
}
