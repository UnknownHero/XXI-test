import { useEffect, useRef, type ReactNode } from 'react'
import { ChevronDown, Clock3 } from 'lucide-react'
import { agentName, time, type Actor, type AgentInfo, type Detail } from '@/ui/shared'
import { phaseNames } from '@/ui/workflow'
import { speaker } from '@/ui/Chats'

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
  return (
    chatEvents.has(h.status) ||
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
    return (
      <Bubble who="Помощник" own={false} at={h.at} phase={h.status}>
        {h.text}
      </Bubble>
    )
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
export function TicketThread({ t, actor }: { t: Detail; actor: Actor }) {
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
          who={m.role === 'user' ? (actor.id === t.author ? 'Вы · автор' : 'Автор') : speaker(m)}
          own={m.role === 'user' && actor.id === t.author}
          at={m.at}
        >
          {m.text}
        </Bubble>
      ))}
      {showRegisteredText && (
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
          {registeredText}
        </Bubble>
      )}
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
