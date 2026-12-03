import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { api, Alert, Spinner, useOperation, useResource, type Detail } from './shared'
import type { Chat } from '../chat'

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
  useEffect(() => {
    if (chat?.ticketId) open(chat.ticketId)
  }, [chat?.ticketId, open])
  if (!chat) return view.error ? <Alert>{view.error}</Alert> : <Spinner />
  return (
    <section className="wb-panel wb-form">
      <h2>
        {chat.number} · {chat.title}
      </h2>
      <p>{chat.clinic} · Диалог до регистрации</p>
      <div role="log" aria-label="Переписка по заявке" className="tk-log">
        {chat.messages.map((m, i) => (
          <div className="tk-event" key={i}>
            <div>
              <strong>
                {m.role === 'user'
                  ? 'Автор заявки'
                  : m.source === 'system'
                    ? 'Система'
                    : 'Помощник'}
              </strong>
              <p>{m.text}</p>
            </div>
          </div>
        ))}
      </div>
      <div>
        <Button
          className="wb-primary"
          disabled={op.busy}
          onClick={() =>
            void op.run(async () => {
              const result = await api<Detail>('manual', { chatId: id })
              changed()
              open(result.id)
            })
          }
        >
          Взять в работу
        </Button>
      </div>
      {op.error && <Alert>{op.error}</Alert>}
    </section>
  )
}
