import { useEffect, useState } from 'react'
import { chatPhase, unavailableHelp } from './workflow'
import { TicketDiagnostics } from './Technical'
import { ChatAuthorComposer } from './ManualForm'
import { ChatLog, ChatBubbles, RequestHeading } from './RequestChat'
import { Alert, Spinner, api, time, useResource, type Actor, type Chat } from './shared'

export function Conversation({
  id,
  actor,
  open,
  changed,
}: {
  id: string
  actor: Actor
  open: (id: string) => void
  changed: () => void
}) {
  const res = useResource<Chat | null>(id, () => api('chat', { id }), null)
  const [chat, setChat] = useState<Chat | null>(null)
  useEffect(() => {
    if (res.data) setChat(res.data)
  }, [res.data])
  if (!chat || chat.id !== id) return res.error ? <Alert>{res.error}</Alert> : <Spinner />
  const phase = chatPhase(chat)
  return (
    <div className="wb-stack request-chat">
      <section className="wb-thread">
        <RequestHeading number={chat.number} title={chat.title} phase={phase} />
        {res.error && <Alert>{res.error}</Alert>}
        <ChatLog count={chat.messages.length}>
          <ChatBubbles messages={chat.messages} authorName={actor.name} mine />
        </ChatLog>
        {!chat.closed && (chat.pending || phase === 'agent_unavailable') && (
          <div className="tk-turn" role="status">
            {chat.pending?.busy ? (
              <Spinner label="Помощник готовит ответ…" />
            ) : (
              <>
                <p>
                  {chat.pending && 'Сообщение сохранено. '}
                  {unavailableHelp}
                </p>
                {chat.pending?.error && <small>{chat.pending.error}</small>}
                {chat.pending?.nextAttemptAt && (
                  <small>Следующая попытка · {time(chat.pending.nextAttemptAt)} МСК</small>
                )}
              </>
            )}
          </div>
        )}
        {!chat.closed && chat.draft && (
          <div className="request-preview">
            <strong>Черновик заявки</strong>
            <p>{chat.draft}</p>
          </div>
        )}
      </section>
      {(!chat.closed || chat.ticketId) && (
        <ChatAuthorComposer
          openRegistered={open}
          actor={actor}
          chat={chat}
          onChat={setChat}
          refresh={() => {
            res.refresh()
            changed()
          }}
          onDone={(ticket) => {
            changed()
            open(ticket.id)
          }}
        />
      )}
      {chat.messages.some((m) => m.role === 'user') && <TicketDiagnostics chatId={id} />}
    </div>
  )
}
