import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Building2, MessagesSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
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
import { TicketAuthorComposer } from '@/ui/ManualForm'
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
  const supplementAttempt = useRef<{ text: string; key: string; revision: number } | null>(null)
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
    detail.refresh()
    changed()
  }
  const act = (send: () => Promise<Detail>) => void op.run(async () => update(await send()))
  const decide = (route: Route, note: string, expectedVersion: number, onSent: () => void) =>
    void op.run(async () => {
      const next = await api('decide', { id, route, note, expectedVersion })
      onSent()
      update(next)
    })
  const owner = actor.role === 'admin' && t?.author === actor.id
  const supplement =
    !!t?.currentQuestion && (t.status === 'delivered' || t.status === 'in_progress')
  const answer = (text: string, onSent: () => void) => {
    if (!t) return
    void op.run(async () => {
      let next: Detail
      if (supplement) {
        const revision = t.history.filter((h) => h.status === 'question_sent').length
        const old = supplementAttempt.current
        const attempt =
          old?.revision === revision && old.text === text
            ? old
            : { text, revision, key: eventCode() }
        supplementAttempt.current = attempt
        next = await api('supplement', { id, ...attempt })
      } else {
        next = await api('clarify', {
          id,
          text,
          recipient: 'agent',
          expectedVersion: t.decisionVersion,
        })
      }
      onSent()
      update(next)
    })
  }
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
              {t.requestedService && <span>Запрошен отдел: {t.requestedService}</span>}
              {t.route && <span>Назначен отдел: {t.route}</span>}
            </div>
            <h3 className="thread-label">Переписка</h3>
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
              {t.nextAttemptAt && (
                <p>
                  <small>
                    Следующая попытка ·{' '}
                    <time dateTime={t.nextAttemptAt}>{time(t.nextAttemptAt)} МСК</time>
                  </small>
                </p>
              )}
            </div>
          </section>
          {actor.role === 'dispatcher' && (
            <DecisionForm
              key={t.id}
              t={t}
              busy={op.busy}
              actor={actor}
              decide={decide}
              askWithForm={(form, expectedVersion, onSent) =>
                void op.run(async () => {
                  const next = await api('askWithForm', {
                    id,
                    templateId: form.id,
                    templateVersion: form.version,
                    expectedVersion,
                  })
                  onSent()
                  update(next)
                })
              }
              delegate={(text, eventId, expectedVersion, onSent) =>
                void op.run(async () => {
                  const next = await api('delegateToAgent', { id, text, eventId, expectedVersion })
                  onSent()
                  update(next)
                })
              }
              take={(expectedVersion, onTaken) =>
                void op.run(async () => {
                  const next = await api('manual', { id, expectedVersion })
                  onTaken()
                  update(next)
                })
              }
              reply={(text, eventId, onSent) =>
                void op.run(async () => {
                  const next = await api('dispatcherReply', { id: t.id, eventId, text })
                  onSent()
                  update(next)
                })
              }
            />
          )}
          {owner && (
            <TicketAuthorComposer
              actor={actor}
              key={t.id}
              ticket={t}
              busy={op.busy}
              onAnswer={answer}
              onDone={update}
            />
          )}
          {actor.role === 'service' &&
            actor.department === t.route &&
            ['delivered', 'in_progress'].includes(t.status) && (
              <ServiceReply key={t.id} actor={actor} ticket={t} onDone={update} />
            )}
          {op.error && <Alert>{op.error}</Alert>}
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
          <Audit t={t} agent={agent} />
          <TicketDiagnostics id={t.id} />
        </>
      )}
    </div>
  )
}
