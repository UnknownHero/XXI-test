import { useState } from 'react'
import { Headset, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { routes, type Detail, type Route } from '@/ui/shared'
import { templateDestination } from '@/engine/template-destination'

export function DecisionForm({
  t,
  busy,
  decide,
}: {
  t: Detail
  busy: boolean
  decide: (route: Route, note: string) => void
}) {
  const suggestedQuestion = t.suggestion === 'Уточнение' && t.suggestedResponder === 'applicant'
  const [route, setRoute] = useState<Route | ''>(
    () =>
      (t.suggestion && t.suggestion !== 'Уточнение' ? t.suggestion : null) ??
      templateDestination(t.template) ??
      (suggestedQuestion ? 'Уточнение' : ''),
  )
  const [question, setQuestion] = useState(suggestedQuestion ? t.reply || '' : '')
  const [comment, setComment] = useState('')
  const asking = route === 'Уточнение'
  const note = asking ? question : comment
  return (
    <form
      className="tk-compose"
      onSubmit={(e) => {
        e.preventDefault()
        if (route && !busy && (!asking || note.trim())) decide(route, note.trim())
      }}
    >
      <h3>
        <Headset size={16} />
        Решение диспетчера
      </h3>
      <label className="wb-field">
        Маршрут
        <select
          className="wb-select"
          aria-label="Маршрут"
          disabled={busy}
          value={route}
          onChange={(e) => setRoute(e.target.value as Route | '')}
        >
          <option value="" disabled>
            Выберите службу или уточнение
          </option>
          {routes.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
      </label>
      {route && (
        <label className="wb-field">
          {asking ? 'Вопрос автору' : 'Комментарий к решению'}
          <Textarea
            className="wb-textarea small"
            maxLength={2000}
            disabled={busy}
            value={note}
            onChange={(e) => (asking ? setQuestion(e.target.value) : setComment(e.target.value))}
          />
        </label>
      )}
      <div>
        <Button
          className="wb-primary"
          disabled={busy || !route || (asking && !note.trim())}
          type="submit"
        >
          {asking
            ? 'Отправить вопрос'
            : route
              ? 'Отправить в службу · ' + route
              : 'Отправить в службу'}
          <Send size={15} />
        </Button>
      </div>
    </form>
  )
}
