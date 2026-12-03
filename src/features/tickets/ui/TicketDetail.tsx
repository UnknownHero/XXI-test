import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Building2, Headset, MessagesSquare, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  Alert,
  PanelTitle,
  Spinner,
  Status,
  api,
  eventCode,
  time,
  useOperation,
  useResource,
  type Actor,
  type AgentInfo,
  type Detail,
  type Route,
} from '@/ui/shared'
import { nextActor, nextStep, phaseOf } from '@/ui/workflow'
import { TicketDiagnostics } from '@/ui/Technical'
import { ManualForm } from '@/ui/ManualForm'
import { ServiceReply } from '@/ui/ServiceReply'
import { DecisionForm } from './DispatcherDecision'
import { TicketThread, Audit } from './TicketTimeline'
import '@/ui/ticket-thread.css'

function guidance(t: Detail, actor: Actor): string {
  if (phaseOf(t) === 'agent_unavailable') {
    if (actor.role === 'dispatcher')
      return 'Можно взять обращение в работу вручную или дождаться автоматического повтора.'
    if (t.author !== actor.id)
      return 'Заявка сохранена. Автор может передать её диспетчеру. Сервис повторит разбор после восстановления.'
  }
  return nextStep(t)
}

export function TicketDetail({
  actor,
  agent,
  id,
  back,
  changed,
}: {
  actor: Actor
  agent?: AgentInfo
  id: string
  back: () => void
  changed: () => void
}) {
  const detail = useResource<Detail | null>(id, () => api('detail', { id }), null)
  const op = useOperation()
  const [optimistic, setOptimistic] = useState<Detail | null>(null)
  const [note, setNote] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [typedEdits, setTypedEdits] = useState<{ id: string; values: Record<string, string> }>({
    id: '',
    values: {},
  })
  const supplementAttempt = useRef<{ text: string; key: string; revision: number } | null>(null)
  const [dispatchText, setDispatchText] = useState('')
  const [replyEvent, setReplyEvent] = useState(eventCode)
  const t =
    optimistic && (!detail.data || optimistic.history.length > detail.data.history.length)
      ? optimistic
      : detail.data
  const lastPhase = useRef<string | null>(null)
  const currentPhase = t ? phaseOf(t) : null
  useEffect(() => {
    if (currentPhase && currentPhase !== lastPhase.current) {
      lastPhase.current = currentPhase
      changed()
    }
  }, [currentPhase, changed])
  const update = (next: Detail) => {
    setOptimistic(next)
    setNote('')
    setTypedEdits({ id: '', values: {} })
    setFormOpen(false)
    detail.refresh()
    changed()
  }
  const act = (send: () => Promise<Detail>) => void op.run(async () => update(await send()))
  const decide = (route: Route, note: string) =>
    t && act(() => api('decide', { id, route, note, expectedVersion: t.decisionVersion }))
  const owner = actor.role === 'admin' && t?.author === actor.id
  const reviewing = actor.role === 'dispatcher' && t?.status === 'review'
  const canTake =
    t &&
    (!t.dispatcherClaimed ||
      t.status === 'requested_info' ||
      (t.status === 'queued' && !t.attempts))
  const canHand =
    t &&
    !t.manual &&
    (['registered', 'review'].includes(t.status) || (t.status === 'queued' && !t.attempts))
  const supplement =
    !!t?.currentQuestion && (t.status === 'delivered' || t.status === 'in_progress')
  const answer = (text: string) => {
    if (!t) return
    if (!supplement)
      return act(() => api('clarify', { id, text, expectedVersion: t.decisionVersion }))
    const revision = t.history.filter((h) => h.status === 'question_sent').length
    const old = supplementAttempt.current
    const attempt =
      old?.revision === revision && old.text === text ? old : { text, revision, key: eventCode() }
    supplementAttempt.current = attempt
    return act(() => api('supplement', { id, ...attempt }))
  }
  const authorTurn = owner && !op.busy && (t?.status === 'requested_info' || supplement)
  const firstAnalysisPaused =
    owner &&
    t?.status === 'registered' &&
    currentPhase === 'agent_unavailable' &&
    !t.history.some((entry) => entry.status === 'author_replied')
  const formAvailable = authorTurn || (!op.busy && firstAnalysisPaused)
  return (
    <div className="wb-stack">
      <button type="button" className="wb-back" onClick={back}>
        <ArrowLeft size={15} />
        Назад
      </button>
      {detail.error && <Alert>{detail.error}</Alert>}
      {!t ? (
        detail.loading && <Spinner />
      ) : (
        <>
          <section className="wb-panel tk-thread">
            <PanelTitle icon={MessagesSquare} extra={<Status value={phaseOf(t)} />}>
              <span className="wb-id-tag">{t.number}</span> {t.title}
            </PanelTitle>
            <div className="tk-scope">
              <Building2 size={14} />
              {t.clinic}
              {t.route && <> · Служба «{t.route}»</>}
            </div>
            <TicketThread t={t} actor={actor} />
            <div className="tk-turn" data-current-phase={phaseOf(t)} aria-live="polite">
              <strong>
                {t.status === 'done'
                  ? 'Итог'
                  : supplement
                    ? 'Кто отвечает · Автор заявки'
                    : 'Кто отвечает · ' + nextActor(t)}
              </strong>
              <p>
                {supplement
                  ? 'Служба уже получила заявку. Ответ автора дополнит эту же карточку.'
                  : guidance(t, actor)}
              </p>
              {t.lastError &&
                (t.status === 'registered' ||
                  (t.status === 'queued' && actor.role === 'dispatcher')) && (
                  <p>
                    <small>{t.lastError}</small>
                  </p>
                )}
              {actor.role === 'dispatcher' &&
                (currentPhase === 'delivery_conflict' || currentPhase === 'delivery_blocked') && (
                  <Button
                    type="button"
                    className="wb-primary"
                    disabled={op.busy}
                    onClick={() =>
                      act(() => api('retryAfterReconciliation', { id, attempt: t.attempts }))
                    }
                  >
                    Повторить доставку после сверки
                  </Button>
                )}
              {t.nextAttemptAt && (
                <p>
                  <small>
                    Следующая попытка ·{' '}
                    <time dateTime={t.nextAttemptAt}>{time(t.nextAttemptAt)} МСК</time>
                  </small>
                </p>
              )}
            </div>
            {reviewing && (
              <DecisionForm
                key={t.id + ':' + t.decisionVersion}
                t={t}
                busy={op.busy}
                decide={decide}
              />
            )}
            {actor.role === 'dispatcher' && (reviewing || t.dispatcherClaimed) && (
              <form
                className="tk-compose"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (!dispatchText.trim() || op.busy) return
                  void op.run(async () => {
                    const result = await api('dispatcherReply', {
                      id: t.id,
                      eventId: replyEvent,
                      text: dispatchText.trim(),
                    })
                    setDispatchText('')
                    setReplyEvent(eventCode())
                    update(result)
                  })
                }}
              >
                <label className="wb-field">
                  Сообщение диспетчера
                  <Textarea
                    className="wb-textarea small"
                    maxLength={2000}
                    value={dispatchText}
                    disabled={op.busy}
                    onChange={(e) => {
                      setDispatchText(e.target.value)
                      setReplyEvent(eventCode())
                    }}
                  />
                </label>
                <div>
                  <Button
                    className="wb-primary"
                    type="submit"
                    disabled={op.busy || !dispatchText.trim()}
                  >
                    <Send size={15} />
                    Отправить сообщение
                  </Button>
                </div>
              </form>
            )}
            {authorTurn && !formOpen && (
              <form
                className="tk-compose"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (note.trim() && !op.busy) answer(note.trim())
                }}
              >
                <label className="wb-field">
                  Ответ по заявке
                  <Textarea
                    aria-label="Ответ по заявке"
                    className="wb-textarea small"
                    maxLength={2000}
                    disabled={op.busy}
                    placeholder="Напишите ответ…"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
                <div>
                  <Button className="wb-primary" type="submit" disabled={op.busy || !note.trim()}>
                    <Send size={15} />
                    Отправить ответ
                  </Button>
                </div>
              </form>
            )}
            {formAvailable && (
              <div className="tk-manual-options">
                <ManualForm
                  kind="ticket"
                  supplement={supplement}
                  agentTemplate={t.template}
                  onAgentSubmit={
                    supplement || (t.status === 'requested_info' && !t.agentPaused && !t.manual)
                      ? answer
                      : undefined
                  }
                  agentBusy={op.busy}
                  initialAnswers={typedEdits.values}
                  initialTemplateId={typedEdits.id}
                  revisionKey={t.status + ':' + (t.currentQuestion || '')}
                  onAnswersChange={(id, values) => setTypedEdits({ id, values })}
                  id={t.id}
                  autoOpen={!!t.agentPaused || firstAnalysisPaused}
                  initialText={note}
                  onTextChange={setNote}
                  onOpenChange={setFormOpen}
                  onDone={update}
                />
              </div>
            )}
            {actor.role === 'dispatcher' && !reviewing && canTake && (
              <div className="tk-footer">
                <Button
                  type="button"
                  className="wb-light"
                  variant="outline"
                  disabled={op.busy}
                  onClick={() => act(() => api('manual', { id }))}
                >
                  <Headset size={15} />
                  Взять в работу
                </Button>
              </div>
            )}
            {owner && canHand && (
              <div className="tk-footer">
                <Button
                  type="button"
                  className="wb-light"
                  variant="outline"
                  disabled={op.busy}
                  onClick={() => act(() => api('manual', { id }))}
                >
                  <Headset size={15} />
                  Передать диспетчеру
                </Button>
              </div>
            )}
            {actor.role === 'service' &&
              actor.department === t.route &&
              ['delivered', 'in_progress'].includes(t.status) && (
                <ServiceReply ticket={t} onDone={update} />
              )}
            {op.error && <Alert>{op.error}</Alert>}
          </section>
          <Audit t={t} agent={agent} />
          <TicketDiagnostics id={t.id} />
        </>
      )}
    </div>
  )
}
