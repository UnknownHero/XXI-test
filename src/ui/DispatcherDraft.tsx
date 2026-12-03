import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { api, Alert, Spinner, useOperation, useResource, type Detail } from './shared'
import type { Chat } from './shared'
import { ChatAddress } from './MessageAddress'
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
    <div className="wb-stack">
      <section className="wb-panel wb-form">
        <h2>
          {chat.number} · {chat.title}
        </h2>
        <p>{chat.clinic} · Диалог до регистрации</p>
        <h3 className="thread-label">Переписка</h3>
        <div role="log" aria-label="Переписка по заявке" className="tk-log" tabIndex={0}>
          {chat.messages.map((m, i) => (
            <div className={m.source === 'system' ? 'tk-event' : 'tk-row'} key={i}>
              {m.source === 'system' && <span className="tk-dot" aria-hidden="true" />}
              <div className={m.source === 'system' ? undefined : 'tk-balloon'}>
                <strong>
                  <ChatAddress message={m} authorName={authorName} own={false} />
                </strong>
                <p>{m.text}</p>
              </div>
            </div>
          ))}
        </div>
      </section>
      <section className="wb-panel wb-form">
        <h3>Ручная обработка</h3>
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
