import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Bot, CheckCircle2, FileText } from 'lucide-react'
import { agentUnavailable, unavailableHelp } from './workflow'
import { TicketDiagnostics } from './Technical'
import { ChatAuthorComposer } from './ManualForm'
import { ChatAddress } from './MessageAddress'
import {
  Alert,
  PanelTitle,
  Spinner,
  Status,
  agentName,
  api,
  time,
  useResource,
  type AgentInfo,
  type Actor,
  type Chat,
} from './shared'

export function Conversation({
  id,
  actor,
  agent,
  open,
  changed,
}: {
  id: string
  actor: Actor
  agent?: AgentInfo
  open: (id: string) => void
  changed: () => void
}) {
  const res = useResource<Chat | null>(id, () => api('chat', { id }), null)
  const [chat, setChat] = useState<Chat | null>(null)
  const thread = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (res.data) setChat(res.data)
  }, [res.data])
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight
  }, [chat?.messages.length])
  const unavailable =
    !!chat && !chat.closed && agentUnavailable(chat.agentPaused, chat.pending?.error)
  return (
    <div className="wb-stack">
      <section className="wb-panel wb-thread">
        <PanelTitle
          icon={Bot}
          extra={
            chat?.closed ? (
              <span className="wb-status state-done">
                <i />
                Закрыта
              </span>
            ) : unavailable ? (
              <Status value="agent_unavailable" />
            ) : undefined
          }
        >
          {chat && <span className="wb-id-tag">{chat.number}</span>}
          {chat?.title || 'Помощник по заявке'}
        </PanelTitle>
        {res.error && <Alert>{res.error}</Alert>}
        {res.loading && !chat && <Spinner />}
        {chat && chat.id === id && (
          <>
            {unavailable && (
              <div className="wb-turn-state" role="status">
                <p>{unavailableHelp}</p>
              </div>
            )}
            <div className="wb-agent-meta">
              <Bot size={15} />
              <span>
                Текущий помощник · <strong>{agentName(agent)}</strong>
              </span>
              {agent?.mode === 'pi' &&
                agent.thinking &&
                !agentName(agent).includes(agent.thinking) && (
                  <span>Рассуждение · {agent.thinking}</span>
                )}
            </div>
            <h3 className="thread-label">Переписка</h3>
            <div
              className="wb-messages"
              ref={thread}
              role="log"
              aria-label="Переписка по заявке"
              aria-live="polite"
              tabIndex={0}
            >
              {!chat.messages.length && (
                <div className="wb-greeting">
                  <span className="wb-guide-icon">
                    <Bot size={24} />
                  </span>
                  <h3>Чем помочь?</h3>
                  <p>
                    Опишите проблему своими словами. До регистрации можно дополнить или исправить
                    заявку.
                  </p>
                </div>
              )}
              {chat.messages.map((m, i) => (
                <div
                  className={'wb-message ' + (m.role === 'user' ? 'from-user' : 'from-bot')}
                  key={i}
                >
                  <small>
                    <ChatAddress message={m} authorName={actor.name} own={m.role === 'user'} />
                  </small>
                  <p>{m.text}</p>
                </div>
              ))}
            </div>
            {!chat.closed && chat.pending && (
              <div className="wb-turn-state" role="status">
                {chat.pending.busy ? (
                  <Spinner label="Сообщение сохранено. Помощник готовит ответ…" />
                ) : (
                  <>
                    <strong>Ответ пока не получен</strong>
                    <p>
                      Сообщение сохранено. Обработчик автоматически повторит запрос, когда помощник
                      будет доступен.
                    </p>
                    <small>Попыток обработки · {chat.pending.attempts}</small>
                    {chat.pending.nextAttemptAt && (
                      <p>Следующая попытка · {time(chat.pending.nextAttemptAt)} МСК</p>
                    )}
                    {chat.pending.error && <p>{chat.pending.error}</p>}
                  </>
                )}
              </div>
            )}
            {!chat.closed && chat.draft && (
              <div className="wb-draft">
                <div>
                  <FileText size={16} />
                  <b>Черновик заявки</b>
                </div>
                <p>{chat.draft}</p>
              </div>
            )}
            {chat.ticketId && (
              <div className="wb-chat-ticket">
                <CheckCircle2 size={17} />
                <button type="button" className="wb-link" onClick={() => open(chat.ticketId!)}>
                  Открыть заявку <ArrowRight size={14} />
                </button>
              </div>
            )}
            {chat.closed && (
              <p className="wb-chat-closed">
                Беседа закрыта. Статус и история доступны в карточке заявки.
              </p>
            )}
          </>
        )}
      </section>
      {chat?.id === id && !chat.closed && (
        <>
          <ChatAuthorComposer
            actor={actor}
            chat={chat}
            onChat={(next, registered) => {
              setChat(next)
              if (registered && next.ticketId) open(next.ticketId)
            }}
            refresh={() => {
              res.refresh()
              changed()
            }}
            onDone={(ticket) => {
              changed()
              open(ticket.id)
            }}
          />
          <TicketDiagnostics chatId={id} />
        </>
      )}
    </div>
  )
}
