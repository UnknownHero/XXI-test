import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Alert, api, uid, useOperation, type Detail } from './shared'

export function ServiceReply({
  ticket,
  onDone,
}: {
  ticket: Detail
  onDone: (data: Detail) => void
}) {
  const [text, setText] = useState('')
  const [manual, setManual] = useState(false)
  const [key, setKey] = useState(uid)
  const op = useOperation()
  const form = manual || ticket.agentPaused
  const next = ticket.status === 'delivered' ? 'Принять в работу' : 'Завершить задачу'
  const send = (move: boolean) =>
    void op.run(async () => {
      if (ticket.status !== 'delivered' && ticket.status !== 'in_progress') return
      const result = await api('serviceReply', {
        id: ticket.id,
        key,
        expectedStatus: ticket.status,
        text,
        move,
      })
      setText('')
      setKey(uid())
      onDone(result)
    })
  return (
    <section className="wb-panel wb-form" aria-label="Ответ назначенной службы">
      {form && <h3>Форма исполнителя · {ticket.route}</h3>}
      <label className="wb-field">
        {form ? 'Комментарий к выполнению' : 'Сообщение службы'}
        <Textarea
          className="wb-textarea small"
          maxLength={2000}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setKey(uid())
          }}
          disabled={op.busy}
        />
      </label>
      <div className="kx-actions">
        {!form && (
          <Button
            className="wb-primary"
            disabled={op.busy || !text.trim()}
            onClick={() => send(false)}
          >
            Отправить сообщение
          </Button>
        )}
        <Button
          variant={form ? 'default' : 'outline'}
          disabled={op.busy}
          onClick={() => send(true)}
        >
          {next}
        </Button>
        {!ticket.agentPaused && (
          <Button variant="ghost" disabled={op.busy} onClick={() => setManual(!manual)}>
            {manual ? 'Вернуться к переписке' : 'Заполнить форму вручную'}
          </Button>
        )}
      </div>
      {op.error && <Alert>{op.error}</Alert>}
    </section>
  )
}
