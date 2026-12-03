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
  const questionId = ticket?.questionRevision ?? 0
  const turn = mode === 'question' || supplement ? `${mode}:${questionId}` : mode
  const baseRevision = chat
    ? `chat:${id}`
    : mode === 'question'
      ? `requested_info:${questionId}`
      : supplement
        ? `supplement:${questionId}`
        : 'registered:0'
  // Pausing/resuming an agent is not a new turn: a started intake form stays editable.
  const full = !['handoff', 'readOnly'].includes(mode)
  const options = useResource<ManualFormOptions | null>(
    JSON.stringify([
      kind,
      id,
      turn,
      ticket?.currentQuestion,
      (chat ?? ticket)?.template,
      chat?.messages.length,
    ]),
    () => (full ? api('manualFormOptions', { kind, id }) : Promise.resolve(null)),
    null,
    full ? 3500 : 0,
  )
  // Detail and options poll independently. Never authorize a draft for question A
  // using question B's revision, even when both questions have the same wording.
  const observed = options.data?.revision
  const inSync = !observed || observed === baseRevision || observed.startsWith(baseRevision + ':')
  const data = inSync ? options.data : null
  const draft = useComposerDraft(turn, data)
  const [target, setTarget] = useState<{ to: Recipient; turn: string } | null>(null)
  const defaultTo: Recipient = supplement
    ? 'thread'
    : chat || (mode === 'question' && !ticket?.manual && !ticket?.agentPaused)
      ? 'agent'
      : 'dispatcher'
  // Untouched new turns can pick a sensible default. A dirty draft never silently
  // changes recipient: if its turn expired, explicitly choose where to reuse it.
  const to = target?.turn === turn ? target.to : draft.hasDraft && target ? '' : defaultTo
  const mark = () => {
    if (to && target?.turn !== turn) setTarget({ to, turn })
  }
  const allowAgent = !!chat || mode === 'question'
  const agent = to === 'agent'
  const department = to === 'ИТ' || to === 'Эксплуатация' ? to : null
  const saved = !!chat?.messages.some((m) => m.role === 'user')
  const retry = agent && !!chat?.pending
  const confirm = agent && !retry && !!chat?.draftVersion && !!chat.draft && draft.empty
  const bareHandoff =
    mode === 'handoff' ||
    (mode === 'intake' && phaseOf(ticket!) !== 'agent_unavailable' && !draft.hasDraft)
  const readOnly = !full || bareHandoff
  const showFields = !readOnly || draft.hasDraft
  const limit = chat || mode === 'intake' ? 4000 : 2000
  const manual = useOperation()
  const helper = useOperation()
  const busy = manual.busy || ('busy' in props && props.busy)
  const [attempt, setAttempt] = useState<{
    key: string
    body: string
    acknowledge: () => void
  } | null>(null)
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
    attempt.acknowledge()
    setAttempt(null)
  }, [chat, attempt])

  // Plain handoff must not wait for a model or form options. For
  // ticket questions the revision comes from the server, not from local time.
  const revision = data?.revision ?? (inSync && chat && !chat.template ? baseRevision : null)
  const handOnly = bareHandoff || (mode === 'intake' && !draft.hasDraft)
  const hasContent = Boolean(draft.body || (!agent && chat && saved && draft.empty))
  const canWrite = !!to && (!agent || allowAgent) && (!supplement || to === 'thread')
  const enabled =
    !busy &&
    (handOnly ||
      (inSync &&
        !draft.needsModeChoice &&
        canWrite &&
        !(agent && helper.busy) &&
        (confirm ||
          (retry
            ? !chat?.pending?.busy && draft.empty
            : draft.complete &&
              (!draft.card || !options.error) &&
              draft.body.length <= limit &&
              hasContent &&
              (agent || supplement || !!revision)))))
  const label = bareHandoff
    ? 'Передать сохранённую заявку диспетчеру'
    : retry
      ? 'Повторить запрос'
      : confirm
        ? 'Зарегистрировать заявку'
        : 'Отправить'

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!enabled || mode === 'readOnly') return
    const generation = draft.generation.current
    const clear = () => {
      if (draft.clearIfCurrent(generation) && !draft.inactiveDraft) setTarget(null)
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
            setAttempt({
              key: messageId,
              body: draft.body,
              acknowledge: () => draft.clearIfCurrent(generation),
            })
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
        const payload = {
          revision,
          templateId: draft.card?.id ?? null,
          templateVersion: draft.card?.version ?? null,
          answers: draft.card ? { ...draft.values, ...draft.checked!.answers } : {},
          text: draft.card ? '' : draft.body,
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
  if (mode === 'readOnly' && !draft.hasDraft) return null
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
                    ? 'Ответ получит ИИ-помощник.'
                    : 'Ответ получит диспетчер для ручного разбора.'}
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
          {draft.retired.map(([key, old]) => (
            <section key={key}>
              <strong>Неотправленные поля прежней формы «{old.card.title}»</strong>
              <p>Эти сведения можно скопировать. Они не будут отправлены.</p>
              <dl>
                {old.card.fields.map((field) => (
                  <div key={field}>
                    <dt>{field}</dt>
                    <dd>{old.edits[field] ?? old.initial[field]}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          {!inSync && (
            <small role="status">
              Вопрос изменился. Дождитесь обновления карточки, прежде чем отправлять ответ.
            </small>
          )}
          {(data?.form || (draft.needsModeChoice && !readOnly)) && (
            <div className="reply-template">
              <label className="wb-field">
                Способ ответа
                <select
                  className="wb-select"
                  aria-label="Способ ответа"
                  disabled={isLocked || !inSync || options.loading}
                  value={draft.needsModeChoice ? '' : draft.card ? 'form' : 'text'}
                  onChange={(e) => {
                    mark()
                    draft.select(e.target.value === 'form' ? 'form' : 'text')
                  }}
                >
                  {draft.needsModeChoice && (
                    <option value="" disabled>
                      Выберите способ ответа
                    </option>
                  )}
                  <option value="text">Текстом</option>
                  {data?.form && <option value="form">По форме</option>}
                </select>
              </label>
              {data?.form && <strong>{data.form.title}</strong>}
            </div>
          )}
          {draft.needsModeChoice ? (
            <small role="status">
              Прежняя форма не выбрана для текущего шага. Её поля не будут отправлены.
            </small>
          ) : !draft.card ? (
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
          ) : (
            <TypedFields
              key={draft.key}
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
          {draft.body.length > limit && (
            <small>Сократите сообщение до {limit} знаков вместе с названиями полей.</small>
          )}
          {chat?.draft && agent && (
            <small>
              Проверьте черновик. Для регистрации не вводите новый ответ. Для исправления отправьте
              изменения помощнику.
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
