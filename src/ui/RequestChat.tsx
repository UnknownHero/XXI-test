import { useEffect, useRef, type ReactNode } from 'react'
import { ChatAddress } from './MessageAddress'
import { Status, time, type Chat } from './shared'

export function RequestHeading({
  number,
  title,
  phase,
  clinic,
}: {
  number: string
  title: string
  phase: string
  clinic?: string
}) {
  return (
    <header className="request-heading">
      <h1>
        <span className="wb-id-tag">{number}</span> {title}
      </h1>
      <div className="request-meta">
        <Status value={phase} />
        {clinic && <span className="request-clinic">{clinic}</span>}
      </div>
    </header>
  )
}

export function Stamp({ at }: { at?: string | null }) {
  return at ? <time dateTime={at}>{time(at)} МСК</time> : null
}

export function Bubble({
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
      className={notice ? 'tk-event' : 'tk-row' + (own ? ' tk-mine' : '')}
      data-history-phase={phase}
    >
      {notice && <span className="tk-dot" aria-hidden="true" />}
      <div className={notice ? undefined : 'tk-balloon'}>
        <header className="tk-event-heading">
          <strong>{who}</strong>
          <Stamp at={at} />
        </header>
        <p>{children}</p>
      </div>
    </div>
  )
}

export function ChatBubbles({
  messages,
  authorName,
  mine,
}: {
  messages: Chat['messages']
  authorName?: string
  mine: boolean
}) {
  return messages.map((m, i) => (
    <Bubble
      key={m.messageId ?? i}
      who={<ChatAddress message={m} authorName={authorName} own={mine} />}
      own={mine && m.role === 'user'}
      at={m.at}
      notice={i > 0 && m.source === 'system'}
    >
      {m.text}
    </Bubble>
  ))
}

// Follow new messages unless the reader has scrolled up to an earlier turn.
export function ChatLog({ count, children }: { count: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    if (box.current && follow.current) box.current.scrollTop = box.current.scrollHeight
  }, [count])
  return (
    <div
      className="tk-log"
      role="log"
      aria-label="Переписка по заявке"
      tabIndex={0}
      ref={box}
      onScroll={(e) => {
        const el = e.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      }}
    >
      {children}
    </div>
  )
}
