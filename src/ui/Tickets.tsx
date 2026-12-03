import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  MessagesSquare,
  Headset,
  ChevronDown,
  Clock3,
  GitPullRequest,
  Hash,
  PencilLine,
  Send,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Alert,
  PanelTitle,
  Spinner,
  Status,
  api,
  eventCode,
  routes,
  time,
  useOperation,
  useResource,
  agentName,
  type Actor,
  type AgentInfo,
  type Detail,
  type Route,
  type Ticket,
} from './shared'
import { phaseOf, phaseNames, nextStep, nextActor } from './workflow'
import { TicketDiagnostics } from './Technical'
import { speaker } from './Chats'
import { ManualForm } from './ManualForm'
import { ServiceReply } from './ServiceReply'
import { templateDestination } from '../engine/template-destination'
import './ticket-thread.css'

const presets = [
  { eventId: 'E01', clinic: 'МХЦ', text: 'Не печатает принтер регистратуры' },
  { eventId: 'E02', clinic: 'Детская', text: 'Протекает кран в подсобке' },
  { eventId: 'E03', clinic: 'МХЦ', text: 'В кабинете опять проблема' },
]
export function Intake({
  actor,
  open,
  changed,
}: {
  actor: Actor
  open: (id: string) => void
  changed: () => void
}) {
  const [draftNumber, setDraftNumber] = useState(0)
  const [editedEventId, setEditedEventId] = useState<string | null>(null)
  const reservation = useResource(
    actor.id + ':' + draftNumber,
    () => api<string>('reserveEventId'),
    '',
    0,
  )
  const eventId = editedEventId ?? reservation.data
  const [text, setText] = useState('')
  const [receipt, setReceipt] = useState<Ticket | null>(null)
  const operation = useOperation()
  const send = (ev: FormEvent) => {
    ev.preventDefault()
    if (!text.trim() || !eventId.trim()) return
    void operation.run(async () => {
      const ticket = await api<Ticket>('submit', {
        eventId: eventId.trim(),
        clinic: actor.clinic,
        text: text.trim(),
      })
      setReceipt(ticket)
      setEditedEventId(null)
      setDraftNumber((previous) => previous + 1)
      setText('')
      changed()
    })
  }
  return (
    <div className="wb-intake-layout">
      <div className="wb-stack">
        {receipt && <Receipt key={receipt.id} receipt={receipt} open={open} />}
        <section className="wb-panel">
          <PanelTitle icon={PencilLine}>Сведения о заявке</PanelTitle>
          <form className="wb-form" onSubmit={send}>
            <label className="wb-field">
              Клиника
              <span className="wb-readonly">
                <Building2 size={16} />
                {actor.clinic}
              </span>
            </label>
            <div className="wb-field">
              <label htmlFor="request-text">Что произошло?</label>
              <Textarea
                id="request-text"
                className="wb-textarea"
                placeholder="Например, не печатает принтер на стойке регистрации"
                value={text}
                onChange={(e) => setText(e.target.value)}
                required
                disabled={operation.busy}
                maxLength={4000}
              />
              <small>
                Укажите место, оборудование и характер проблемы. Используйте вымышленные сведения.
              </small>
            </div>
            <details className="wb-details">
              <summary>
                <Hash size={14} />
                Внешнее событие
              </summary>
              <label className="wb-field">
                <span className="wb-help">
                  Одинаковый идентификатор и текст в этой клинике вернут исходную квитанцию.
                </span>
                <Input
                  className="wb-input wb-mono"
                  aria-label="Идентификатор события"
                  value={eventId}
                  placeholder={reservation.loading ? 'Получаем номер…' : 'Введите номер события'}
                  onChange={(e) => setEditedEventId(e.target.value)}
                  disabled={operation.busy}
                  required
                  maxLength={200}
                />
              </label>
            </details>
            {reservation.error && editedEventId === null && (
              <Alert>
                Не удалось получить номер события.{' '}
                <button type="button" className="wb-link" onClick={reservation.refresh}>
                  Повторить
                </button>
                {' '}или введите свой номер в разделе «Внешнее событие».
              </Alert>
            )}
            {operation.error && <Alert>{operation.error}</Alert>}
            <div className="wb-form-footer">
              <Button
                type="submit"
                className="wb-primary"
                disabled={operation.busy || !text.trim() || !eventId.trim()}
              >
                {operation.busy ? 'Регистрируем…' : 'Зарегистрировать заявку'}
                <ArrowRight size={16} />
              </Button>
            </div>
          </form>
        </section>
      </div>
      <aside className="wb-aside">
        <section className="wb-guide">
          <span className="wb-guide-icon">
            <GitPullRequest size={22} />
          </span>
          <h2>Путь заявки</h2>
          <ol className="wb-steps">
            <li>
              <strong>Регистрация</strong>
              <small>Сразу получите номер заявки.</small>
            </li>
            <li>
              <strong>Проверка маршрута</strong>
              <small>
                Система выберет маршрут. Если нужны подробности, диспетчер свяжется с автором.
              </small>
            </li>
            <li>
              <strong>Исполнение</strong>
              <small>Служба возьмёт задачу в работу.</small>
            </li>
          </ol>
        </section>
        {presets.some((p) => p.clinic === actor.clinic) && (
          <section className="wb-panel wb-presets">
            <h3>Тестовые примеры</h3>
            {presets
              .filter((p) => p.clinic === actor.clinic)
              .map((p) => (
                <button
                  type="button"
                  disabled={operation.busy}
                  aria-label={p.eventId + ' ' + p.text}
                  key={p.eventId}
                  onClick={() => {
                    setEditedEventId(p.eventId)
                    setText(p.text)
                    setReceipt(null)
                  }}
                >
                  <span>{p.eventId}</span>
                  {p.text}
                  <ArrowDownRight size={13} />
                </button>
              ))}
          </section>
        )}
      </aside>
    </div>
  )
}

function Receipt({ receipt, open }: { receipt: Ticket; open: (id: string) => void }) {
  const live = useResource<Ticket | null>(receipt.id, () => api('detail', { id: receipt.id }), null)
  const current = live.data || receipt
  return (
    <section className="wb-receipt" aria-live="polite">
      <CheckCircle2 size={22} />
      <div>
        <h2>{receipt.duplicate ? 'Заявка была принята ранее' : 'Заявка зарегистрирована'}</h2>
        <p>
          {receipt.clinic} · {time(receipt.createdAt)}
        </p>
        <p className="wb-receipt-code">
          Квитанция <b>{receipt.number}</b>
        </p>
        <p className="wb-receipt-code">
          Внешнее событие <span className="wb-mono">{receipt.eventId}</span>
        </p>
        <Status value={phaseOf(current)} />
        <p>{nextStep(current)}</p>
        {live.error && <p role="status">Обновить статус сейчас не удалось.</p>}
        <button className="wb-link" onClick={() => open(receipt.id)}>
          Открыть карточку <ArrowRight size={14} />
        </button>
      </div>
    </section>
  )
}

type HistoryEvent = Detail['history'][number]
const chatEvents = new Set([
  'registered',
  'manual_review',
  'dispatcher_claimed',
  'question_sent',
  'author_replied',
  'route_confirmed',
  'delivered',
  'in_progress',
  'dispatcher_replied',
  'service_message',
  'done',
])

function isChatEvent(h: HistoryEvent) {
  return chatEvents.has(h.status) || (h.status === 'dispatcher_route_wait' && h.speaker === 'agent' && !!h.text)
}

function Stamp({ at }: { at?: string | null }) {
  return at ? (
    <time dateTime={at} title={time(at) + ' МСК'}>
      {time(at)} МСК
    </time>
  ) : null
}
function Bubble({
  who,
  own,
  at,
  children,
  phase,
}: {
  who: string
  own?: boolean
  at?: string | null
  children: ReactNode
  phase?: string
}) {
  return (
    <div className={'tk-row ' + (own ? 'tk-mine' : '')} data-history-phase={phase}>
      <div className="tk-balloon">
        <header>
          <strong>{who}</strong>
          <Stamp at={at} />
        </header>
        <p>{children}</p>
      </div>
    </div>
  )
}
function ThreadEvent({ h, t, actor }: { h: HistoryEvent; t: Detail; actor: Actor }) {
  if (h.status === 'dispatcher_route_wait' && h.speaker === 'agent')
    return <Bubble who="Помощник" own={false} at={h.at} phase={h.status}>{h.text}</Bubble>
  if (h.status === 'dispatcher_replied')
    return (
      <Bubble who="Диспетчер" own={actor.role === 'dispatcher'} at={h.at} phase={h.status}>
        {h.text || h.note}
      </Bubble>
    )
  if (h.status === 'service_message')
    return (
      <Bubble
        who={t.route ? 'Служба «' + t.route + '»' : 'Исполнитель'}
        own={actor.role === 'service' && actor.department === t.route}
        at={h.at}
        phase={h.status}
      >
        {h.text || h.note}
      </Bubble>
    )
  const whoOwns = t.author === actor.id
  if (h.status === 'question_sent' || h.status === 'author_replied') {
    const isAnswer = h.status === 'author_replied'
    const marker = isAnswer
      ? /^(.*?) (?:ответил\(а\) диспетчеру: |добавил\(а\) уточнение: )([\s\S]*)$/u
      : /^(.*?) (?:направил(?:\(а\))? вопрос автору [^:]*: |запросил\(а\) уточнение\. )([\s\S]*)$/u
    const legacy = h.note.match(marker)
    const agent = h.speaker === 'agent'
    const sender = agent ? 'Помощник' : isAnswer ? 'Автор' : 'Диспетчер'
    const authorName = isAnswer && whoOwns ? 'Вы' : legacy?.[1]
    return (
      <Bubble
        own={isAnswer ? whoOwns : !agent && actor.role === 'dispatcher'}
        who={sender + (authorName ? ' · ' + authorName : '')}
        at={h.at}
        phase={h.status}
      >
        {h.text || legacy?.[2] || h.note}
      </Bubble>
    )
  }
  return (
    <div className="tk-event" data-history-phase={h.status}>
      <span className="tk-dot" aria-hidden="true" />
      <div>
        <div className="tk-event-heading">
          <strong>{phaseNames[h.status] || h.status}</strong>
          <Stamp at={h.at} />
        </div>
        {h.status === 'registered' ? <p>Квитанция {t.number}</p> : h.note && <p>{h.note}</p>}
      </div>
    </div>
  )
}
function TicketThread({ t, actor }: { t: Detail; actor: Actor }) {
  const box = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const transcript = t.chatMessages || []
  const receipt = transcript.at(-1)
  // Registration and handoff have their own durable events below the confirmed text.
  const finalReceipt =
    receipt?.source === 'system' &&
    (receipt.text ===
      'Заявка ' + t.number + ' зарегистрирована. Её статус доступен в списке заявок.' ||
      receipt.text === 'Заявка ' + t.number + ' передана диспетчеру для ручной проверки.')
  const messages = finalReceipt ? transcript.slice(0, -1) : transcript
  const visible = t.history.filter(isChatEvent)
  useEffect(() => {
    if (box.current && follow.current) box.current.scrollTop = box.current.scrollHeight
  }, [messages.length, visible.length])
  const initial = t.originalText || t.text
  return (
    <div
      className="tk-log"
      ref={box}
      role="log"
      tabIndex={0}
      aria-label="Переписка по заявке"
      onScroll={(e) => {
        const el = e.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      }}
    >
      {messages.map((m, i) => (
        <Bubble
          key={'m' + i}
          who={m.role === 'user' ? (actor.id === t.author ? 'Вы · автор' : 'Автор') : speaker(m)}
          own={m.role === 'user' && actor.id === t.author}
          at={m.at}
        >
          {m.text}
        </Bubble>
      ))}
      <Bubble
        who={
          messages.length
            ? 'Зарегистрированный текст заявки'
            : actor.id === t.author
              ? 'Вы · заявка из формы'
              : 'Автор · заявка из формы'
        }
        own={actor.id === t.author}
        at={t.createdAt}
      >
        {initial}
      </Bubble>
      {visible.map((h, i) => (
        <ThreadEvent key={'h' + i} h={h} t={t} actor={actor} />
      ))}
      {t.currentQuestion &&
        !visible.some(
          (h) =>
            h.status === 'question_sent' &&
            (h.text === t.currentQuestion || h.note.includes(t.currentQuestion!)),
        ) && <Bubble who="Вопрос автору">{t.currentQuestion}</Bubble>}
    </div>
  )
}

function DecisionForm({
  t,
  busy,
  decide,
}: {
  t: Detail
  busy: boolean
  decide: (route: Route, note: string) => void
}) {
  const suggestedQuestion = t.suggestion === 'Уточнение' && t.suggestedResponder === 'applicant'
  const [route, setRoute] = useState<Route | ''>(() =>
    (t.suggestion && t.suggestion !== 'Уточнение' ? t.suggestion : null) ??
    templateDestination(t.template) ?? (suggestedQuestion ? 'Уточнение' : ''),
  )
  const [question, setQuestion] = useState(suggestedQuestion ? t.reply || '' : '')
  const [comment, setComment] = useState('')
  const asking = route === 'Уточнение'
  const note = asking ? question : comment
  return (
    <form
      className="tk-compose"
      onSubmit={(e) => {
        e.preventDefault()
        if (route && !busy && (!asking || note.trim())) decide(route, note.trim())
      }}
    >
      <h3>
        <Headset size={16} />
        Решение диспетчера
      </h3>
      <label className="wb-field">
        Маршрут
        <select
          className="wb-select"
          aria-label="Маршрут"
          disabled={busy}
          value={route}
          onChange={(e) => setRoute(e.target.value as Route | '')}
        >
          <option value="" disabled>
            Выберите службу или уточнение
          </option>
          {routes.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </label>
      {route && (
        <label className="wb-field">
          {asking ? 'Вопрос автору' : 'Комментарий к решению'}
          <Textarea
            className="wb-textarea small"
            maxLength={2000}
            disabled={busy}
            value={note}
            onChange={(e) => (asking ? setQuestion(e.target.value) : setComment(e.target.value))}
          />
        </label>
      )}
      <div>
        <Button className="wb-primary" disabled={busy || !route || (asking && !note.trim())} type="submit">
          {asking ? 'Отправить вопрос' : route ? 'Отправить в службу · ' + route : 'Отправить в службу'}
          <Send size={15} />
        </Button>
      </div>
    </form>
  )
}
function guidance(t: Detail, actor: Actor): string {
  if (phaseOf(t) === 'agent_unavailable') {
    if (actor.role === 'dispatcher')
      return 'Можно взять обращение в работу вручную или дождаться автоматического повтора.'
    if (t.author !== actor.id)
      return 'Заявка сохранена. Автор может передать её диспетчеру. Сервис повторит разбор после восстановления.'
  }
  return nextStep(t)
}
function Audit({ t, agent }: { t: Detail; agent?: AgentInfo }) {
  return (
    <details className="tk-audit wb-panel">
      <summary>
        <Clock3 size={17} />
        История обработки<span>{t.history.length} событий</span>
        <ChevronDown size={16} />
      </summary>
      <dl className="tk-facts">
        <div>
          <dt>Регистрация</dt>
          <dd>{time(t.createdAt)} МСК</dd>
        </div>
        <div>
          <dt>Обработчик</dt>
          <dd>{t.suggestionSource || agentName(agent)}</dd>
        </div>
        {t.route && (
          <div>
            <dt>Назначенная служба</dt>
            <dd>{t.route}</dd>
          </div>
        )}
      </dl>
      <ol>
        {t.history.map((h, i) => (
          <li
            key={i}
            data-audit-phase={h.status}
            data-history-phase={isChatEvent(h) ? undefined : h.status}
          >
            <div>
              <strong>{phaseNames[h.status] || h.status}</strong>
              <Stamp at={h.at} />
            </div>
            {h.note && <p>{h.note}</p>}
            {h.attempt != null && !/попытк[а-я]*\s*№?\s*\d+/iu.test(h.note) && (
              <small>Попытка №{h.attempt}</small>
            )}
            {h.nextAttemptAt && <small>Повтор · {time(h.nextAttemptAt)} МСК</small>}
          </li>
        ))}
      </ol>
    </details>
  )
}
export function TicketDetail({
  actor,
  agent,
  id,
  back,
  changed,
}: {
  actor: Actor
  agent?: AgentInfo
  id: string
  back: () => void
  changed: () => void
}) {
  const detail = useResource<Detail | null>(id, () => api('detail', { id }), null)
  const op = useOperation()
  const [optimistic, setOptimistic] = useState<Detail | null>(null)
  const [note, setNote] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [typedEdits, setTypedEdits] = useState<{ id: string; values: Record<string, string> }>({
    id: '',
    values: {},
  })
  const supplementAttempt = useRef<{ text: string; key: string; revision: number } | null>(null)
  const [dispatchText, setDispatchText] = useState('')
  const [replyEvent, setReplyEvent] = useState(eventCode)
  const t =
    optimistic && (!detail.data || optimistic.history.length > detail.data.history.length)
      ? optimistic
      : detail.data
  const lastPhase = useRef<string | null>(null)
  const currentPhase = t ? phaseOf(t) : null
  useEffect(() => {
    if (currentPhase && currentPhase !== lastPhase.current) {
      lastPhase.current = currentPhase
      changed()
    }
  }, [currentPhase, changed])
  const update = (next: Detail) => {
    setOptimistic(next)
    setNote('')
    setTypedEdits({ id: '', values: {} })
    setFormOpen(false)
    detail.refresh()
    changed()
  }
  const act = (name: string, fields: Record<string, unknown> = {}) =>
    void op.run(async () => update(await api<Detail>(name, { id, ...fields })))
  const decide = (route: Route, note: string) => act('decide', { route, note })
  const owner = actor.role === 'admin' && t?.author === actor.id
  const reviewing = actor.role === 'dispatcher' && t?.status === 'review'
  const canTake = t && (!t.dispatcherClaimed || t.status === 'requested_info')
  const canHand =
    t &&
    !t.manual &&
    (['registered', 'review'].includes(t.status) || (t.status === 'queued' && !t.attempts))
  const supplement = !!t?.currentQuestion && (t.status === 'delivered' || t.status === 'in_progress')
  const answer = (text: string) => {
    if (!supplement || !t) return act('clarify', { text })
    const revision = t.history.filter(h => h.status === 'question_sent').length
    const old = supplementAttempt.current
    if (!old || old.revision !== revision || old.text !== text)
      supplementAttempt.current = { text, revision, key: eventCode() }
    return act('supplement', { ...supplementAttempt.current })
  }
  const authorTurn = owner && !op.busy && (t?.status === 'requested_info' || supplement)
  const firstAnalysisPaused =
    owner && t?.status === 'registered' && currentPhase === 'agent_unavailable' &&
    !t.history.some((entry) => entry.status === 'author_replied')
  const formAvailable = authorTurn || (!op.busy && firstAnalysisPaused)
  return (
    <div className="wb-stack">
      <button type="button" className="wb-back" onClick={back}>
        <ArrowLeft size={15} />
        Назад
      </button>
      {detail.error && <Alert>{detail.error}</Alert>}
      {!t ? (
        detail.loading && <Spinner />
      ) : (
        <>
          <section className="wb-panel tk-thread">
            <PanelTitle icon={MessagesSquare} extra={<Status value={phaseOf(t)} />}>
              <span className="wb-id-tag">{t.number}</span> {t.title}
            </PanelTitle>
            <div className="tk-scope">
              <Building2 size={14} />
              {t.clinic}
              {t.route && <> · Служба «{t.route}»</>}
            </div>
            <TicketThread t={t} actor={actor} />
            <div className="tk-turn" data-current-phase={phaseOf(t)} aria-live="polite">
              <strong>{t.status === 'done' ? 'Итог' : supplement ? 'Кто отвечает · Автор заявки' : 'Кто отвечает · ' + nextActor(t)}</strong>
              <p>{supplement ? 'Служба уже получила заявку. Ответ автора дополнит эту же карточку.' : guidance(t, actor)}</p>
              {t.lastError && (t.status === 'registered' || (t.status === 'queued' && actor.role === 'dispatcher')) && (
                <p><small>{t.lastError}</small></p>
              )}
              {t.nextAttemptAt && (
                <p><small>Следующая попытка · <time dateTime={t.nextAttemptAt}>{time(t.nextAttemptAt)} МСК</time></small></p>
              )}
            </div>
            {reviewing && (
              <DecisionForm key={t.id} t={t} busy={op.busy} decide={decide} />
            )}
            {actor.role === 'dispatcher' && (reviewing || t.dispatcherClaimed) && (
              <form
                className="tk-compose"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!dispatchText.trim() || op.busy) return
                  void op.run(async () => {
                    const result = await api<Detail>('dispatcherReply', {
                      id: t.id,
                      eventId: replyEvent,
                      text: dispatchText.trim(),
                    })
                    setDispatchText('')
                    setReplyEvent(eventCode())
                    update(result)
                  })
                }}
              >
                <label className="wb-field">
                  Сообщение диспетчера
                  <Textarea
                    className="wb-textarea small"
                    maxLength={2000}
                    value={dispatchText}
                    disabled={op.busy}
                    onChange={(e) => {
                      setDispatchText(e.target.value)
                      setReplyEvent(eventCode())
                    }}
                  />
                </label>
                <div>
                  <Button
                    className="wb-primary"
                    type="submit"
                    disabled={op.busy || !dispatchText.trim()}
                  >
                    <Send size={15} />
                    Отправить сообщение
                  </Button>
                </div>
              </form>
            )}
            {authorTurn && !formOpen && (
              <form
                className="tk-compose"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (note.trim() && !op.busy) answer(note.trim())
                }}
              >
                <label className="wb-field">
                  Ответ по заявке
                  <Textarea
                    aria-label="Ответ по заявке"
                    className="wb-textarea small"
                    maxLength={2000}
                    disabled={op.busy}
                    placeholder="Напишите ответ…"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
                <div>
                  <Button className="wb-primary" type="submit" disabled={op.busy || !note.trim()}>
                    <Send size={15} />
                    Отправить ответ
                  </Button>
                </div>
              </form>
            )}
            {formAvailable && (
              <div className="tk-manual-options">
                <ManualForm
                  kind="ticket"
                  supplement={supplement}
                  agentTemplate={t.template}
                  onAgentSubmit={
                    supplement || (t.status === 'requested_info' && !t.agentPaused && !t.manual)
                      ? answer
                      : undefined
                  }
                  agentBusy={op.busy}
                  initialAnswers={typedEdits.values}
                  initialTemplateId={typedEdits.id}
                  revisionKey={t.status + ':' + (t.currentQuestion || '')}
                  onAnswersChange={(id, values) => setTypedEdits({ id, values })}
                  id={t.id}
                  autoOpen={!!t.agentPaused || firstAnalysisPaused}
                  initialText={note}
                  onTextChange={setNote}
                  onOpenChange={setFormOpen}
                  onDone={update}
                />
              </div>
            )}
            {actor.role === 'dispatcher' && !reviewing && canTake && (
              <div className="tk-footer">
                <Button
                  type="button"
                  className="wb-light"
                  variant="outline"
                  disabled={op.busy}
                  onClick={() => act('manual')}
                >
                  <Headset size={15} />
                  Взять в работу
                </Button>
              </div>
            )}
            {owner && canHand && (
              <div className="tk-footer">
                <Button
                  type="button"
                  className="wb-light"
                  variant="outline"
                  disabled={op.busy}
                  onClick={() => act('manual')}
                >
                  <Headset size={15} />
                  Передать диспетчеру
                </Button>
              </div>
            )}
            {actor.role === 'service' &&
              actor.department === t.route &&
              ['delivered', 'in_progress'].includes(t.status) && (
                <ServiceReply ticket={t} onDone={update} />
              )}
            {op.error && <Alert>{op.error}</Alert>}
          </section>
          <Audit t={t} agent={agent} />
          <TicketDiagnostics id={t.id} />
        </>
      )}
    </div>
  )
}
