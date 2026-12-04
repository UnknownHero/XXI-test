import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { api, Alert, Spinner, useOperation, useResource } from './shared'
import type { Chat } from './shared'
import { ChatLog, ChatBubbles, RequestHeading } from './RequestChat'
import { chatPhase } from './workflow'
import { useParticipantName } from './Participants'

export function DispatcherDraft({
  id,
  open,
  changed,
}: {
  id: string
  open: (id: string) => void
  changed: () => void
}) {
  const view = useResource<Chat | null>(
    'dispatcher-draft-' + id,
    () => api('dispatcherDraft', { id }),
    null,
  )
  const op = useOperation()
  const chat = view.data
  const authorName = useParticipantName(chat?.author)
  useEffect(() => {
    if (chat?.ticketId) open(chat.ticketId)
  }, [chat?.ticketId, open])
  if (!chat) return view.error ? <Alert>{view.error}</Alert> : <Spinner />
  return (
    <div className="wb-stack request-chat">
      <section className="wb-thread">
        <RequestHeading
          number={chat.number}
          title={chat.title}
          phase={chatPhase(chat)}
          clinic={chat.clinic}
        />
        <ChatLog count={chat.messages.length}>
          <ChatBubbles messages={chat.messages} authorName={authorName} mine={false} />
        </ChatLog>
      </section>
      <section className="request-take">
        <Button
          className="wb-primary"
          disabled={op.busy}
          onClick={() =>
            void op.run(async () => {
              const result = await api('manual', { chatId: id })
              changed()
              open(result.id)
            })
          }
        >
          Взять в работу
        </Button>
        {op.error && <Alert>{op.error}</Alert>}
      </section>
    </div>
  )
}
