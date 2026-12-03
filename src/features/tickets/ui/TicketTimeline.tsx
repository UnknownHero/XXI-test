import { useEffect, useRef, type ReactNode } from 'react'
import { ChevronDown, Clock3 } from 'lucide-react'
import { agentName, time, type Actor, type AgentInfo, type Detail } from '@/ui/shared'
import { phaseNames } from '@/ui/workflow'
import { address, ChatAddress, participant } from '@/ui/MessageAddress'
import { useParticipantName } from '@/ui/Participants'
import type { MessageRecipient } from '@/domain/conversation'

type HistoryEvent = Detail['history'][number]
const chatEvents = new Set([
  'registered',
  'manual_review',
  'agent_delegated',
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
  return (
    chatEvents.has(h.status) ||
    (h.status === 'recommendation_ready' && h.recipient === 'dispatcher') ||
    (h.status === 'dispatcher_route_wait' && h.speaker === 'agent' && !!h.text)
  )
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
  notice,
}: {
  who: ReactNode
  own?: boolean
  at?: string | null
  children: ReactNode
  phase?: string
  notice?: boolean
}) {
  return (
    <div
      className={notice ? 'tk-event' : 'tk-row ' + (own ? 'tk-mine' : '')}
      data-history-phase={phase}
    >
      {notice && <span className="tk-dot" aria-hidden="true" />}
      <div className={notice ? undefined : 'tk-balloon'}>
        <header>
          <strong>{who}</strong>
          <Stamp at={at} />
        </header>
        <p>{children}</p>
      </div>
    </div>
  )
}
const questionNote =
  /^(.*?) (?:направил(?:\(а\))? вопрос автору [^:]*: |запросил\(а\) уточнение\. )([\s\S]*)$/u
const answerNote =
  /^(.*?) (?:ответил\(а\) (?:диспетчеру|на вопрос): |добавил\(а\) уточнение: )([\s\S]*)$/u
function questionSender(h: HistoryEvent) {
  if (h.speaker) return h.speaker
  if (/ направил вопрос автору /u.test(h.note)) return 'agent'
  if (questionNote.test(h.note)) return 'dispatcher'
}
function ThreadEvent({
  h,
  t,
  actor,
  authorName,
}: {
  h: HistoryEvent
  t: Detail
  actor: Actor
  authorName?: string
}) {
  const senderName = useParticipantName(h.senderId)
  const status = h.status
  const question = status === 'question_sent'
  const answer = status === 'author_replied'
  const route = status === 'route_confirmed'
  const routeNote =
    route &&
    h.note.match(
      /^(?:(.*?) подтвердил\(а\) маршрут|Автодиспетчер назначил службу) «(ИТ|Эксплуатация)»/u,
    )
  const legacy = question ? h.note.match(questionNote) : answer ? h.note.match(answerNote) : null
  let sender = h.speaker ?? undefined
  let to: MessageRecipient | null | undefined = h.recipient
  let body = h.text || legacy?.[2] || h.note
  if (question) {
    sender ??= questionSender(h)
    to ??= 'applicant'
  } else if (answer) {
    sender ??= 'applicant'
    // A reply could go to a different recipient than the one who asked (e.g.
    // a manual handoff). Only a recorded address or an explicit legacy note is evidence.
    if (legacy && h.note.startsWith(legacy[1] + ' ответил(а) диспетчеру: ')) to ??= 'dispatcher'
  } else if (route) {
    if (routeNote) {
      sender ??= routeNote[1] ? 'dispatcher' : 'agent'
      to ??= routeNote[2] === 'ИТ' ? 'ИТ' : 'Эксплуатация'
    }
    body = h.note && h.text && !h.note.includes(h.text) ? h.note + ' ' + h.text : h.note || body
  } else if (status === 'agent_delegated' || status === 'dispatcher_replied') {
    sender ??= 'dispatcher'
    to ??= status === 'agent_delegated' ? 'agent' : 'thread'
    body ||= phaseNames[status]
  } else if (status === 'recommendation_ready' || status === 'dispatcher_route_wait') {
    sender ??= 'agent'
    to ??= 'dispatcher'
  } else if (status === 'service_message') {
    sender ??= 'service'
  } else {
    return <LifecycleNotice h={h} number={t.number} />
  }
  const own = h.senderId ? h.senderId === actor.id : sender === 'applicant' && t.author === actor.id
  const name =
    (status === 'service_message' && h.text && /^.+ · (ИТ|Эксплуатация)$/u.test(h.note)
      ? h.note
      : undefined) ||
    senderName ||
    (own ? actor.name : undefined) ||
    legacy?.[1] ||
    (routeNote && routeNote[1]) ||
    (sender === 'applicant' ? authorName : undefined)
  return (
    <Bubble
      who={address(
        sender ? participant(sender, name, own) : 'Отправитель не указан',
        to,
        authorName,
      )}
      own={own}
      at={h.at}
      phase={h.status}
    >
      {body || phaseNames[status]}
    </Bubble>
  )
}
function LifecycleNotice({ h, number }: { h: HistoryEvent; number: string }) {
  return (
    <div className="tk-event" data-history-phase={h.status}>
      <span className="tk-dot" aria-hidden="true" />
      <div>
        <div className="tk-event-heading">
          <strong>{phaseNames[h.status] || h.status}</strong>
          <Stamp at={h.at} />
        </div>
        {h.status === 'registered' ? <p>Квитанция {number}</p> : h.note && <p>{h.note}</p>}
      </div>
    </div>
  )
}
export function TicketThread({ t, actor }: { t: Detail; actor: Actor }) {
  const ownerName = useParticipantName(t.author)
  const authorName = ownerName || (actor.id === t.author ? actor.name : undefined)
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
  const registration = t.history.find((h) => h.status === 'registered')
  const registeredText = t.originalText || t.text
  const showRegisteredText = !messages.some((m) => m.role === 'user' && m.text === registeredText)
  const visible = t.history.filter(isChatEvent)
  useEffect(() => {
    if (box.current && follow.current) box.current.scrollTop = box.current.scrollHeight
  }, [messages.length, showRegisteredText, visible.length])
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
          who={<ChatAddress message={m} authorName={authorName} own={actor.id === t.author} />}
          own={m.role === 'user' && actor.id === t.author}
          at={m.at}
          notice={m.source === 'system'}
        >
          {m.text}
        </Bubble>
      ))}
      {showRegisteredText && (
        <Bubble
          notice={!!t.chatId}
          own={!t.chatId && actor.id === t.author}
          who={
            t.chatId
              ? 'Зарегистрированный текст заявки'
              : address(
                  participant('applicant', authorName, actor.id === t.author),
                  registration?.recipient,
                )
          }
          at={t.createdAt}
        >
          {registeredText}
        </Bubble>
      )}
      {visible.map((h, i) => (
        <ThreadEvent key={'h' + i} h={h} t={t} actor={actor} authorName={authorName} />
      ))}
      {t.currentQuestion &&
        !visible.some(
          (h) =>
            h.status === 'question_sent' &&
            (h.text === t.currentQuestion || h.note.includes(t.currentQuestion!)),
        ) && (
          <Bubble who={address('Отправитель не указан', 'applicant', authorName)}>
            {t.currentQuestion}
          </Bubble>
        )}
    </div>
  )
}

export function Audit({ t, agent }: { t: Detail; agent?: AgentInfo }) {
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
