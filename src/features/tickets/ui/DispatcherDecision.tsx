import { useState } from 'react'
import { Headset, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { eventCode, type Detail, type Route } from '@/ui/shared'
import { templateDestination } from '@/engine/template-destination'

type Action = Route | 'message'

export function DecisionForm({
  t,
  busy,
  decide,
  reply,
}: {
  t: Detail
  busy: boolean
  decide: (route: Route, note: string, expectedVersion: number, onSent: () => void) => void
  reply: (text: string, eventId: string, onSent: () => void) => void
}) {
  const reviewing = t.status === 'review'
  const suggestedQuestion = t.suggestion === 'Уточнение' && t.suggestedResponder === 'applicant'
  const [selection, setSelection] = useState<{ action: Action; version: number }>(() => ({
    action: reviewing
      ? (t.requestedService ??
        (t.suggestion !== 'Уточнение' ? t.suggestion : null) ??
        templateDestination(t.template) ??
        (suggestedQuestion ? 'Уточнение' : 'message'))
      : 'message',
    version: t.decisionVersion,
  }))
  const action =
    selection.action === 'message' || (reviewing && selection.version === t.decisionVersion)
      ? selection.action
      : ''
  const asking = action === 'Уточнение'
  const message = action === 'message'
  const [draft, setDraft] = useState<string | null>(null)
  const [eventId, setEventId] = useState(eventCode)
  const text = draft ?? (asking && suggestedQuestion ? t.reply || '' : '')
  const required = asking || message
  const blocked = busy || !action || (required && !text.trim())
  const sent = () => {
    setDraft(null)
    setEventId(eventCode())
    setSelection({ action: 'message', version: t.decisionVersion })
  }
  if (!reviewing && !t.dispatcherClaimed) return null
  return (
    <form
      className="tk-compose"
      onSubmit={(e) => {
        e.preventDefault()
        if (blocked || !action) return
        if (action !== 'message') return decide(action, text.trim(), selection.version, sent)
        reply(text.trim(), eventId, sent)
      }}
    >
      {(reviewing || !action) && (
        <>
          <h3>
            <Headset size={16} /> Решение диспетчера
          </h3>
          <label className="wb-field">
            Действие
            <select
              className="wb-select"
              aria-label="Действие"
              disabled={busy}
              value={action}
              onChange={(e) =>
                setSelection({ action: e.target.value as Action, version: t.decisionVersion })
              }
            >
              {!action && (
                <option value="" disabled>
                  Выберите действие заново
                </option>
              )}
              <option value="message">Оставить сообщение</option>
              {reviewing && (
                <>
                  <option value="Уточнение">Запросить уточнение у автора</option>
                  <option value="ИТ">Направить в ИТ</option>
                  <option value="Эксплуатация">Направить в Эксплуатацию</option>
                </>
              )}
            </select>
          </label>
        </>
      )}
      <label className="wb-field">
        {message ? 'Сообщение диспетчера' : asking ? 'Вопрос автору' : 'Комментарий к решению'}
        <Textarea
          className="wb-textarea small"
          maxLength={2000}
          disabled={busy}
          required={required}
          value={text}
          onChange={(e) => {
            setDraft(e.target.value)
            setEventId(eventCode())
          }}
        />
      </label>
      <div>
        <Button className="wb-primary" disabled={blocked} type="submit">
          {!action
            ? 'Выберите действие заново'
            : message
              ? 'Отправить сообщение'
              : asking
                ? 'Отправить вопрос'
                : 'Отправить в службу · ' + action}
          <Send size={15} />
        </Button>
      </div>
    </form>
  )
}
