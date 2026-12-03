import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { ManualFormOptions } from '../domain/forms'
import { services, type Service } from '../domain/ticket'
import { TypedFields } from './TypedFields'
import { useComposerDraft } from './useComposerDraft'
import {
  Alert,
  api,
  type Actor,
  type Chat,
  type Detail,
  uid,
  useOperation,
  useResource,
} from './shared'
import { phaseOf } from './workflow'

type Recipient = 'agent' | 'dispatcher' | 'thread' | Service
type TicketProps = {
  actor: Actor
  ticket: Detail
  busy: boolean
  onAnswer: (body: string, onSent: () => void) => void
  onDone: (ticket: Detail) => void
}
type ChatProps = {
  actor: Actor
  chat: Chat
  onChat: (chat: Chat, registered?: boolean) => void
  onDone: (ticket: Detail) => void
  refresh: () => void
}

// A change of question/phase should invalidate a command, not erase unsent text.
function ticketMode(t: Detail) {
  if (t.status === 'requested_info') return 'question'
  if (t.currentQuestion && ['delivered', 'in_progress'].includes(t.status)) return 'supplement'
  if (
    !t.manual &&
    t.status === 'registered' &&
    !t.history.some((h) => h.status === 'author_replied')
  )
    return 'intake'
  if (
    !t.manual &&
    (['review', 'registered'].includes(t.status) || (t.status === 'queued' && !t.attempts))
  )
    return 'handoff'
  return 'readOnly'
}

export function TicketAuthorComposer(props: TicketProps) {
  return <AuthorComposer key={props.ticket.id} {...props} />
}
export function ChatAuthorComposer(props: ChatProps) {
  return <AuthorComposer key={props.chat.id} {...props} />
}

function AuthorComposer(props: ChatProps | TicketProps) {
  const chat = 'chat' in props ? props.chat : undefined
  const ticket = 'ticket' in props ? props.ticket : undefined
  const id = (chat ?? ticket)!.id
  const kind = chat ? 'chat' : 'ticket'
  const mode = ticket ? ticketMode(ticket) : 'chat'
  const supplement = mode === 'supplement'
  const turn =
    mode === 'question' || supplement
      ? `${mode}:${ticket!.history.filter((h) => h.status === 'question_sent').length}`
      : mode
  const full = !['handoff', 'readOnly'].includes(mode)
  const hasOptions =
    full && !supplement && (mode !== 'intake' || phaseOf(ticket!) === 'agent_unavailable')
  const options = useResource<ManualFormOptions | null>(
    `${kind}:${id}:${turn}:${hasOptions}:${chat?.messages.length ?? ''}`,
    () => (hasOptions ? api('manualFormOptions', { kind, id }) : Promise.resolve(null)),
    null,
    0,
  )
  const data = options.data
  const suggested = (chat ?? ticket)?.template
  const draft = useComposerDraft(suggested, data)
  const [target, setTarget] = useState<{ to: Recipient; turn: string } | null>(null)
  const defaultTo: Recipient = supplement
    ? 'thread'
    : chat || (mode === 'question' && !ticket?.manual && !ticket?.agentPaused)
      ? 'agent'
      : 'dispatcher'
  // Untouched new turns can pick a sensible default. A dirty draft never silently
  // changes recipient: if its turn expired, explicitly choose where to reuse it.
  const to = target?.turn === turn ? target.to : !draft.empty && target ? '' : defaultTo
  const mark = () => {
    if (to && target?.turn !== turn) setTarget({ to, turn })
  }
  const allowAgent = !!chat || mode === 'question'
  const agent = to === 'agent'
  const department = to === 'ИТ' || to === 'Эксплуатация' ? to : null
  const saved = !!chat?.messages.some((m) => m.role === 'user')
  const retry = agent && !!chat?.pending
  const confirm = agent && !retry && !!chat?.draftVersion && !!chat.draft && draft.empty
  const bareHandoff = mode === 'handoff' || (mode === 'intake' && !hasOptions && draft.empty)
  const readOnly = !full || bareHandoff
  const showFields = !readOnly || !draft.empty
  const limit = chat || mode === 'intake' ? 4000 : 2000
  const manual = useOperation()
  const helper = useOperation()
  const busy = manual.busy || ('busy' in props && props.busy)
  const [attempt, setAttempt] = useState<{ key: string; body: string; generation: number } | null>(
    null,
  )
  const receipt = useRef<{ signature: string; requestId: string } | null>(null)

  useEffect(() => {
    if (
      !chat ||
      !attempt ||
      !(
        chat.pending?.messageId === attempt.key ||
        chat.messages.some((m) => m.role === 'user' && m.messageId === attempt.key)
      )
    )
      return
    draft.clearIfCurrent(attempt.generation)
    setAttempt(null)
  }, [chat, attempt])

  // Plain handoff must not wait for a model or the template catalogue. For
  // ticket questions the revision comes from the server, not from local time.
  const revision =
    data?.revision ?? (chat ? 'chat:' + id : mode === 'intake' ? 'registered:0' : null)
  const handOnly = bareHandoff || (mode === 'intake' && draft.empty)
  const hasContent = Boolean(draft.body || (!agent && chat && saved && draft.empty))
  const canWrite = !!to && (!agent || allowAgent) && (!supplement || to === 'thread')
  const enabled =
    !busy &&
    (handOnly ||
      (canWrite &&
        !(agent && helper.busy) &&
        (confirm ||
          (retry
            ? !chat?.pending?.busy && draft.empty
            : draft.complete &&
              draft.body.length <= limit &&
              hasContent &&
              (agent || supplement || !!revision)))))
  const label =
    bareHandoff && !draft.empty
      ? 'Передать сохранённую заявку диспетчеру'
      : supplement
        ? 'Отправить дополнение'
        : retry
          ? 'Повторить запрос'
          : confirm
            ? 'Зарегистрировать заявку'
            : agent
              ? 'Отправить помощнику'
              : department
                ? department === 'ИТ'
                  ? 'Запросить ИТ'
                  : 'Запросить Эксплуатацию'
                : !to && !handOnly
                  ? 'Выберите адресата'
                  : 'Передать диспетчеру'

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!enabled || mode === 'readOnly') return
    const generation = draft.generation.current
    const clear = () => {
      draft.clearIfCurrent(generation)
      setTarget(null)
    }
    if (handOnly && ticket) {
      void manual.run(async () =>
        props.onDone(await api('manual', { id, expectedVersion: ticket.decisionVersion })),
      )
    } else if (agent && 'chat' in props) {
      void (confirm ? manual : helper).run(async () => {
        try {
          if (confirm && props.chat.draftVersion) {
            props.onChat(
              await api('confirmChat', { id, draftVersion: props.chat.draftVersion }),
              true,
            )
          } else if (props.chat.pending) {
            const { messageId, text } = props.chat.pending
            props.onChat(await api('say', { id, text, messageId }))
          } else {
            const messageId = attempt?.body === draft.body ? attempt.key : uid()
            setAttempt({ key: messageId, body: draft.body, generation })
            props.onChat(await api('say', { id, text: draft.body, messageId }))
          }
        } finally {
          props.refresh()
        }
      })
    } else if ((agent || supplement) && 'ticket' in props) {
      props.onAnswer(draft.body, clear)
    } else if (revision) {
      void manual.run(async () => {
        const published = draft.card && draft.publishedVersion !== null
        const payload = {
          revision,
          templateId: published ? draft.selected : null,
          templateVersion: draft.publishedVersion,
          answers: published ? { ...draft.values, ...draft.checked!.answers } : {},
          text: draft.card && !published ? draft.body : draft.text.trim(),
          ...(chat ? { requestedService: department } : {}),
          ...(chat && attempt?.body === draft.body ? { previousMessageId: attempt.key } : {}),
        }
        const signature = JSON.stringify(payload)
        if (receipt.current?.signature !== signature)
          receipt.current = { signature, requestId: uid() }
        const next = await api('manualFormSubmit', {
          kind,
          id,
          payload: { ...payload, requestId: receipt.current.requestId },
        })
        clear()
        props.onDone(next)
      })
    }
  }
  if (mode === 'readOnly' && draft.empty) return null
  const number = (chat ?? ticket)!.number
  const isLocked = busy || readOnly
  return (
    <form
      className="kx-chat-form reply-card"
      data-composer-for={number}
      aria-label="Сообщение автора"
      onSubmit={submit}
    >
      <header>
        <h3>
          {mode === 'readOnly' ? 'Неотправленный ответ' : 'Ответ в диалоге'} {number}
        </h3>
        <p className="reply-from">
          От: <strong>{props.actor.name}</strong> · Автор заявки
        </p>
      </header>
      {ticket?.currentQuestion && (mode === 'question' || supplement) && (
        <blockquote className="reply-context">
          <strong>Ответ на вопрос</strong>
          <p>{ticket.currentQuestion}</p>
        </blockquote>
      )}
      {bareHandoff && (
        <p className="reply-to">
          Кому: <strong>Диспетчер</strong>. Сохранённая заявка перейдёт на ручной разбор.
        </p>
      )}
      {supplement && to && (
        <p className="reply-to">
          Кому: <strong>Участники заявки</strong>
        </p>
      )}
      {showFields && (
        <>
          {(!supplement || !to) && !readOnly && (
            <label className="wb-field">
              Кому
              <select
                className="wb-select"
                aria-label="Кому"
                value={to}
                disabled={busy}
                onChange={(e) => setTarget({ to: e.target.value as Recipient, turn })}
              >
                {!to && (
                  <option value="" disabled>
                    Выберите адресата нового шага
                  </option>
                )}
                {(allowAgent || agent) && (
                  <option value="agent" disabled={!allowAgent}>
                    ИИ-помощник
                  </option>
                )}
                {supplement ? (
                  <option value="thread">Участники заявки</option>
                ) : (
                  <option value="dispatcher">Диспетчер</option>
                )}
                {chat &&
                  services.map((s) => (
                    <option key={s} value={s}>
                      {s} — через диспетчера
                    </option>
                  ))}
              </select>
            </label>
          )}
          {readOnly && (
            <small role="status">
              Этап изменился. Введённые ниже сведения не отправлены; их можно скопировать.
            </small>
          )}
          {(!to || (agent && !allowAgent)) && !readOnly && (
            <small role="status">
              Этап изменился. Проверьте текст и выберите доступного адресата.
            </small>
          )}
          {department && (
            <small>
              Запрошенный отдел: {department}. Переписку получит диспетчер и подтвердит назначение.
            </small>
          )}
          {!readOnly &&
            !department &&
            !supplement &&
            to &&
            !(agent && (chat ?? ticket)?.agentPaused) && (
              <small>
                {confirm
                  ? 'Готовый черновик будет зарегистрирован под этим номером.'
                  : agent
                    ? 'Сообщение и заполненные поля получит ИИ-помощник.'
                    : 'Сообщение и заполненные поля получит диспетчер для ручного разбора.'}
              </small>
            )}
          {agent && (chat ?? ticket)?.agentPaused && (
            <small>
              Помощник на паузе. Сообщение сохранится до возобновления работы. Чтобы передать его
              человеку сейчас, выберите диспетчера.
            </small>
          )}
          {supplement && (
            <small>Дополнение к вопросу в этой заявке. Повторной доставки не будет.</small>
          )}
          {suggested && !draft.selected && (
            <small>
              Предложен шаблон «{suggested.title}». Можно также ответить своими словами.
            </small>
          )}
          <label className="wb-field">
            Описание или дополнение
            <Textarea
              className="wb-textarea small"
              placeholder="Напишите ответ выбранному адресату…"
              maxLength={limit}
              value={draft.text}
              readOnly={readOnly}
              disabled={busy}
              onChange={(e) => {
                mark()
                draft.write(e.target.value)
              }}
            />
          </label>
          <div className="reply-template" role="group" aria-label="Поля к сообщению">
            <label className="wb-field">
              Шаблон формы
              <select
                className="wb-select"
                aria-label="Шаблон формы"
                disabled={isLocked}
                value={draft.selected}
                onChange={(e) => {
                  if (e.target.value === ':reload') return options.refresh()
                  mark()
                  draft.select(e.target.value)
                }}
              >
                <option value="">Без шаблона — свободный текст</option>
                {suggested && <option value={suggested.id}>{suggested.title}</option>}
                {!supplement &&
                  data?.cards
                    .filter((c) => c.id !== suggested?.id)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                {draft.card &&
                  draft.selected !== suggested?.id &&
                  (supplement || !data?.cards.some((c) => c.id === draft.selected)) && (
                    <option value={draft.selected}>{draft.card.title}</option>
                  )}
                {(options.error || data?.catalogError || manual.error) && (
                  <option value=":reload">Обновить список шаблонов</option>
                )}
              </select>
            </label>
            {draft.card && (
              <TypedFields
                key={draft.selected}
                card={draft.card}
                values={draft.values}
                edited={draft.edits}
                originalErrors={draft.errors}
                showMissing
                disabled={isLocked}
                onChange={(field, value) => {
                  mark()
                  draft.change(field, value)
                }}
              />
            )}
          </div>
          {draft.body.length > limit && (
            <small>Сократите сообщение до {limit} знаков вместе с названиями полей.</small>
          )}
          {chat?.draft && agent && (
            <small>
              Проверьте черновик. Для регистрации оставьте описание пустым и не выбирайте шаблон.
              Для исправления отправьте изменения помощнику.
            </small>
          )}
          {saved && !agent && (
            <small>Сохранённая переписка будет передана вместе с дополнением, если оно есть.</small>
          )}
          {retry && (
            <small>
              Для повтора используется сохранённое сообщение. Чтобы передать дополнение человеку,
              измените получателя.
            </small>
          )}
          {data?.catalogError && <small>{data.catalogError}</small>}
          {options.error && <Alert>{options.error}</Alert>}
        </>
      )}
      {manual.error && <Alert>{manual.error}</Alert>}
      {helper.error && <Alert>{helper.error}</Alert>}
      {mode !== 'readOnly' && (
        <Button className="wb-primary wb-compact" type="submit" disabled={!enabled}>
          <Send size={14} />
          {label}
        </Button>
      )}
    </form>
  )
}
