import { useState } from 'react'
import { Headset, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { api, eventCode, useResource, type Actor, type Detail, type Route } from '@/ui/shared'
import type { KnowledgeCard } from '@/domain/knowledge'
import { templateDestination } from '@/engine/template-destination'

type Action = Route | 'message' | 'agent' | 'take'
type Publication = Pick<KnowledgeCard, 'id' | 'version' | 'title'>

export function DecisionForm({
  t,
  actor,
  busy,
  decide,
  askWithForm,
  reply,
  delegate,
  take,
}: {
  t: Detail
  actor: Actor
  busy: boolean
  decide: (route: Route, note: string, expectedVersion: number, onSent: () => void) => void
  askWithForm: (form: Publication, expectedVersion: number, onSent: () => void) => void
  reply: (text: string, eventId: string, onSent: () => void) => void
  delegate: (text: string, eventId: string, expectedVersion: number, onSent: () => void) => void
  take: (expectedVersion: number, onTaken: () => void) => void
}) {
  const reviewing = t.status === 'review' && t.attempts === 0
  const canDelegate = reviewing || (t.status === 'requested_info' && t.attempts === 0)
  const canMessage = t.status === 'review' || t.dispatcherClaimed
  const discussionOnly = t.attempts > 0 || ['delivered', 'in_progress', 'done'].includes(t.status)
  const canTake =
    t.status !== 'review' &&
    (!t.dispatcherClaimed ||
      (!discussionOnly && (!t.manual || t.status === 'requested_info' || t.status === 'queued')))
  const suggestedQuestion = t.suggestion === 'Уточнение' && t.suggestedResponder === 'applicant'
  const [selection, setSelection] = useState<{ action: Action; version: number }>(() => ({
    action: reviewing
      ? (t.requestedService ??
        (t.suggestion !== 'Уточнение' ? t.suggestion : null) ??
        templateDestination(t.template) ??
        (suggestedQuestion ? 'Уточнение' : 'message'))
      : canMessage
        ? 'message'
        : 'take',
    version: t.decisionVersion,
  }))
  const selected = selection.action
  const available =
    selected === 'message'
      ? canMessage
      : selected === 'take'
        ? canTake
        : selected === 'agent'
          ? canDelegate
          : reviewing
  const action =
    available && (selected === 'message' || selection.version === t.decisionVersion) ? selected : ''
  const asking = action === 'Уточнение'
  const message = action === 'message'
  const taking = action === 'take'
  const ai = action === 'agent'
  const [draft, setDraft] = useState<string | null>(null)
  const [eventId, setEventId] = useState(eventCode)
  const [format, setFormat] = useState<'text' | 'form'>('text')
  const [picked, setPicked] = useState<{ form: Publication; turn: number } | null>(null)
  const attaching = asking && format === 'form'
  const catalogue = useResource<Publication[]>(
    attaching ? `publications:${selection.version}` : 'inactive',
    () => (attaching ? api('replyFormTemplates') : Promise.resolve([])),
    [],
    0,
  )
  // Never silently substitute a newer publication or reuse a selection for another question.
  const form =
    attaching && picked?.turn === selection.version && !catalogue.error
      ? catalogue.data.find((f) => f.id === picked.form.id && f.version === picked.form.version)
      : undefined
  const text = draft ?? (asking && suggestedQuestion ? t.reply || '' : '')
  const required = (asking && !attaching) || message
  const blocked = busy || !action || (attaching && !form) || (required && !text.trim())
  const sent = () => {
    setDraft(null)
    setFormat('text')
    setPicked(null)
    setEventId(eventCode())
    setSelection({ action: 'message', version: t.decisionVersion })
  }
  const heading = `Ответ в диалоге ${t.number}`
  return (
    <form
      className="wb-panel tk-compose reply-card"
      data-composer-for={t.number}
      aria-label={heading}
      onSubmit={(e) => {
        e.preventDefault()
        if (blocked || !action) return
        if (action === 'take')
          return take(selection.version, () =>
            setSelection({ action: 'message', version: t.decisionVersion }),
          )
        if (action === 'agent') return delegate(text.trim(), eventId, selection.version, sent)
        if (action === 'message') return reply(text.trim(), eventId, sent)
        if (attaching) return form && askWithForm(form, selection.version, sent)
        decide(action, text.trim(), selection.version, sent)
      }}
    >
      <header>
        <h3>
          <Headset size={16} aria-hidden="true" /> {heading}
        </h3>
        <p className="reply-from">
          От: <strong>{actor.name}</strong> · Диспетчер
        </p>
      </header>
      <label className="wb-field">
        Кому
        <select
          className="wb-select"
          aria-label="Кому"
          disabled={busy}
          value={action}
          onChange={(e) => {
            if (text) setDraft(text)
            setEventId(eventCode())
            setSelection({ action: e.target.value as Action, version: t.decisionVersion })
          }}
        >
          {!action && (
            <option value="" disabled>
              Выберите получателя заново
            </option>
          )}
          {canMessage && <option value="message">Все участники</option>}
          {canDelegate && <option value="agent">ИИ-помощник</option>}
          {reviewing && (
            <>
              <option value="Уточнение">Автор заявки</option>
              <option value="ИТ">ИТ</option>
              <option value="Эксплуатация">Эксплуатация</option>
            </>
          )}
          {canTake && <option value="take">Диспетчер (я)</option>}
        </select>
      </label>
      <p>
        {!action
          ? 'Состояние заявки изменилось. Выберите получателя заново.'
          : taking
            ? (discussionOnly
                ? 'Вы подключитесь к обсуждению без изменения маршрута.'
                : 'Вы возьмёте заявку на ручной разбор.') + ' Черновик не будет отправлен.'
            : ai
              ? (t.status === 'requested_info' ? 'Открытый вопрос будет отменён. ' : '') +
                (t.agentPaused
                  ? 'Заявка будет ждать включения ИИ.'
                  : 'ИИ обработает заявку по настроенным правилам.')
              : message
                ? 'Сообщение увидят все участники. Этап не изменится.'
                : asking
                  ? 'Заявка будет ждать ответа автора.'
                  : `Заявка будет направлена в службу «${action}».`}
      </p>
      {asking && (
        <label className="wb-field">
          Способ ответа
          <select
            className="wb-select"
            aria-label="Способ ответа"
            value={format}
            disabled={busy}
            onChange={(e) => setFormat(e.target.value === 'form' ? 'form' : 'text')}
          >
            <option value="text">Текстом</option>
            <option value="form">По форме</option>
          </select>
        </label>
      )}
      {attaching ? (
        <>
          <label className="wb-field">
            Шаблон формы
            <select
              className="wb-select"
              aria-label="Шаблон формы"
              required
              disabled={busy || catalogue.loading || !catalogue.data.length}
              value={form?.id ?? ''}
              onChange={(e) => {
                const candidate = catalogue.data.find((f) => f.id === e.target.value)
                setPicked(candidate ? { form: candidate, turn: selection.version } : null)
              }}
            >
              <option value="" disabled>
                {catalogue.loading ? 'Загрузка…' : 'Выберите шаблон'}
              </option>
              {catalogue.data.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.title}
                </option>
              ))}
            </select>
          </label>
          {catalogue.error ? (
            <p role="alert">
              Каталог недоступен. Можно ответить текстом или заново открыть «По форме».
            </p>
          ) : !catalogue.loading && !catalogue.data.length ? (
            <p>Нет опубликованных шаблонов. Можно написать вопрос текстом.</p>
          ) : null}
        </>
      ) : (
        <label className="wb-field">
          {taking
            ? 'Черновик сообщения'
            : ai
              ? 'Инструкция для ИИ (необязательно)'
              : message
                ? 'Сообщение диспетчера'
                : asking
                  ? 'Вопрос автору'
                  : 'Комментарий к решению'}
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
      )}
      <div>
        <Button className="wb-primary" disabled={blocked} type="submit">
          {taking ? 'Взять в работу' : 'Отправить'}
          <Send size={15} />
        </Button>
      </div>
    </form>
  )
}
