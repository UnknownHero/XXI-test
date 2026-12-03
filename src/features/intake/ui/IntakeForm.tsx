import { useState, type FormEvent } from 'react'
import {
  ArrowDownRight,
  ArrowRight,
  Building2,
  CheckCircle2,
  GitPullRequest,
  Hash,
  PencilLine,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Alert,
  PanelTitle,
  Status,
  api,
  time,
  useOperation,
  useResource,
  type Actor,
  type Ticket,
} from '@/ui/shared'
import { nextStep, phaseOf } from '@/ui/workflow'

import examples from '../../../../fixtures/events.json'
import { clearAttempt, pendingAttempt, saveAttempt } from '../pending-attempt'

const presets = examples.filter((example) => example.expected !== 'Ранее принятая заявка')
export function Intake({
  actor,
  open,
  changed,
}: {
  actor: Extract<Actor, { role: 'admin' }>
  open: (id: string) => void
  changed: () => void
}) {
  const [restored] = useState(() => pendingAttempt(actor.id, actor.clinic))
  const [draftNumber, setDraftNumber] = useState(0)
  const [editedEventId, setEditedEventId] = useState<string | null>(restored?.eventId ?? null)
  const reservation = useResource(
    actor.id + ':' + draftNumber,
    () =>
      restored && draftNumber === 0 ? Promise.resolve(restored.eventId) : api('reserveEventId'),
    '',
    0,
  )
  const eventId = editedEventId ?? reservation.data
  const [text, setText] = useState(restored?.text ?? '')
  const [receipt, setReceipt] = useState<Ticket | null>(null)
  const operation = useOperation()
  const send = (ev: FormEvent) => {
    ev.preventDefault()
    if (!text.trim() || !eventId.trim()) return
    void operation.run(async () => {
      const event = { eventId: eventId.trim(), clinic: actor.clinic, text: text.trim() }
      saveAttempt(actor.id, event)
      const ticket = await api('submit', event)
      clearAttempt(actor.id)
      setReceipt(ticket)
      setEditedEventId(null)
      setDraftNumber((previous) => previous + 1)
      setText('')
      changed()
    })
  }
  return (
    <div className="wb-intake-layout">
      <div className="wb-stack">
        {restored && !receipt && draftNumber === 0 && (
          <p role="status">
            Предыдущая отправка не подтверждена. Повторите её с прежним ключом — второй заявки не
            будет.
          </p>
        )}
        {receipt && <Receipt key={receipt.id} receipt={receipt} open={open} />}
        <section className="wb-panel">
          <PanelTitle icon={PencilLine}>Сведения о заявке</PanelTitle>
          <form className="wb-form" onSubmit={send}>
            <label className="wb-field">
              Клиника
              <span className="wb-readonly">
                <Building2 size={16} />
                {actor.clinic}
              </span>
            </label>
            <div className="wb-field">
              <label htmlFor="request-text">Что произошло?</label>
              <Textarea
                id="request-text"
                className="wb-textarea"
                placeholder="Например, не печатает принтер на стойке регистрации"
                value={text}
                onChange={(e) => setText(e.target.value)}
                required
                disabled={operation.busy}
                maxLength={4000}
              />
              <small>
                Укажите место, оборудование и характер проблемы. Используйте вымышленные сведения.
              </small>
            </div>
            <details className="wb-details">
              <summary>
                <Hash size={14} />
                Внешнее событие
              </summary>
              <label className="wb-field">
                <span className="wb-help">
                  Одинаковый идентификатор и текст в этой клинике вернут исходную квитанцию.
                </span>
                <Input
                  className="wb-input wb-mono"
                  aria-label="Идентификатор события"
                  value={eventId}
                  placeholder={reservation.loading ? 'Получаем номер…' : 'Введите номер события'}
                  onChange={(e) => setEditedEventId(e.target.value)}
                  disabled={operation.busy}
                  required
                  maxLength={200}
                />
              </label>
            </details>
            {reservation.error && editedEventId === null && (
              <Alert>
                Не удалось получить номер события.{' '}
                <button type="button" className="wb-link" onClick={reservation.refresh}>
                  Повторить
                </button>{' '}
                или введите свой номер в разделе «Внешнее событие».
              </Alert>
            )}
            {operation.error && <Alert>{operation.error}</Alert>}
            <div className="wb-form-footer">
              <Button
                type="submit"
                className="wb-primary"
                disabled={operation.busy || !text.trim() || !eventId.trim()}
              >
                {operation.busy ? 'Регистрируем…' : 'Зарегистрировать заявку'}
                <ArrowRight size={16} />
              </Button>
            </div>
          </form>
        </section>
      </div>
      <aside className="wb-aside">
        <section className="wb-guide">
          <span className="wb-guide-icon">
            <GitPullRequest size={22} />
          </span>
          <h2>Путь заявки</h2>
          <ol className="wb-steps">
            <li>
              <strong>Регистрация</strong>
              <small>Сразу получите номер заявки.</small>
            </li>
            <li>
              <strong>Проверка маршрута</strong>
              <small>
                Помощник предложит службу или задаст вопрос. Диспетчер может взять заявку в работу.
              </small>
            </li>
            <li>
              <strong>Исполнение</strong>
              <small>Служба возьмёт задачу в работу.</small>
            </li>
          </ol>
        </section>
        {presets.some((p) => p.clinic === actor.clinic) && (
          <section className="wb-panel wb-presets">
            <h3>Тестовые примеры</h3>
            {presets
              .filter((p) => p.clinic === actor.clinic)
              .map((p) => (
                <button
                  type="button"
                  disabled={operation.busy}
                  aria-label={p.eventId + ' ' + p.text}
                  key={p.eventId}
                  onClick={() => {
                    setEditedEventId(p.eventId)
                    setText(p.text)
                    setReceipt(null)
                  }}
                >
                  <span>{p.eventId}</span>
                  {p.text}
                  <ArrowDownRight size={13} />
                </button>
              ))}
          </section>
        )}
      </aside>
    </div>
  )
}

function Receipt({ receipt, open }: { receipt: Ticket; open: (id: string) => void }) {
  const live = useResource<Ticket | null>(receipt.id, () => api('detail', { id: receipt.id }), null)
  const current = live.data || receipt
  return (
    <section className="wb-receipt" aria-live="polite">
      <CheckCircle2 size={22} />
      <div>
        <h2>{receipt.duplicate ? 'Заявка была принята ранее' : 'Заявка зарегистрирована'}</h2>
        <p>
          {receipt.clinic} · {time(receipt.createdAt)}
        </p>
        <p className="wb-receipt-code">
          Квитанция <b>{receipt.number}</b>
        </p>
        <p className="wb-receipt-code">
          Внешнее событие <span className="wb-mono">{receipt.eventId}</span>
        </p>
        <Status value={phaseOf(current)} />
        <p>{nextStep(current)}</p>
        {live.error && <p role="status">Обновить статус сейчас не удалось.</p>}
        <button className="wb-link" onClick={() => open(receipt.id)}>
          Открыть карточку <ArrowRight size={14} />
        </button>
      </div>
    </section>
  )
}
