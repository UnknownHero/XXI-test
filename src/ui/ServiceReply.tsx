import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Alert, api, uid, useOperation, type Actor, type Detail } from './shared'

export function ServiceReply({
  ticket,
  actor,
  onDone,
}: {
  ticket: Detail
  actor: Actor
  onDone: (data: Detail) => void
}) {
  const [text, setText] = useState('')
  const [action, setAction] = useState<'message' | 'delivered' | 'in_progress'>('message')
  const attempt = useRef<{ signature: string; key: string } | null>(null)
  const op = useOperation()
  const move = action !== 'message'
  const stale = move && action !== ticket.status
  const next = ticket.status === 'delivered' ? 'Принять в работу' : 'Завершить задачу'
  const blocked = op.busy || stale || (!move && !text.trim())
  return (
    <form
      className="wb-panel wb-form tk-compose reply-card"
      data-composer-for={ticket.number}
      aria-label={`Ответ в диалоге ${ticket.number}`}
      onSubmit={(e) => {
        e.preventDefault()
        if (blocked) return
        void op.run(async () => {
          const expectedStatus = move ? action : ticket.status
          if (expectedStatus !== 'delivered' && expectedStatus !== 'in_progress') return
          const body = text.trim()
          const signature = JSON.stringify([ticket.id, expectedStatus, body, move])
          if (attempt.current?.signature !== signature) attempt.current = { signature, key: uid() }
          const result = await api('serviceReply', {
            id: ticket.id,
            key: attempt.current.key,
            expectedStatus,
            text: body,
            move,
          })
          attempt.current = null
          setText('')
          setAction('message')
          onDone(result)
        })
      }}
    >
      <header>
        <h3>Ответ в диалоге {ticket.number}</h3>
        <p className="reply-from">
          От: <strong>{actor.name}</strong> · {actor.department}
        </p>
      </header>
      <label className="wb-field">
        Кому
        <select className="wb-select" aria-label="Кому" disabled>
          <option value="message">Все участники</option>
        </select>
      </label>
      <label className="wb-field">
        Действие
        <select
          className="wb-select"
          aria-label="Действие"
          value={stale ? '' : action}
          disabled={op.busy}
          onChange={(e) => {
            const value = e.target.value
            if (value === 'message' || value === 'delivered' || value === 'in_progress')
              setAction(value)
          }}
        >
          {stale && (
            <option value="" disabled>
              Выберите действие заново
            </option>
          )}
          <option value="message">Оставить сообщение</option>
          <option value={ticket.status}>{next}</option>
        </select>
      </label>
      <p>
        {stale
          ? 'Состояние заявки изменилось. Выберите действие заново.'
          : move
            ? `Этап заявки изменится: ${next.toLowerCase()}.`
            : 'Сообщение увидят все участники. Этап не изменится.'}
      </p>
      <label className="wb-field">
        {move ? 'Комментарий к выполнению' : 'Сообщение службы'}
        <Textarea
          className="wb-textarea small"
          maxLength={2000}
          required={!move}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={op.busy}
        />
      </label>
      <div className="kx-actions">
        <Button type="submit" className="wb-primary" disabled={blocked}>
          {stale ? 'Выберите действие заново' : move ? next : 'Отправить сообщение'}
        </Button>
      </div>
      {op.error && <Alert>{op.error}</Alert>}
    </form>
  )
}
