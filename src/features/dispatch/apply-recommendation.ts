import { enqueueTicketProposal } from '../knowledge/proposal-outbox.ts'
import { getDb, remember } from '../../engine/db.ts'
import { settings } from '../../engine/telemetry.ts'
import { withLease, type Job } from '../processing/lease.ts'
import { applyDispatchDecision } from './decision.ts'
import { nextStep, type TicketAnalysis } from '../../domain/dispatch.ts'
import { dispatchSql } from '../../infrastructure/sqlite/queries/dispatch.ts'

export function applyRecommendation(job: Job, analysis: TicketAnalysis) {
  const { model, result, state, proposed } = analysis
  withLease(job, () => {
    if (proposed) enqueueTicketProposal(job.id, proposed)
    getDb()
      .prepare(dispatchSql.recommend)
      .run(
        result.route,
        result.reply,
        result.source,
        result.responder,
        state ? JSON.stringify(state) : null,
        new Date().toISOString(),
        job.id,
      )
    const changed = model.route !== result.route || model.responder !== result.responder
    const note = changed
      ? result.source +
        ' предложил «' +
        model.route +
        '». После проверки полей выбран маршрут «' +
        result.route +
        '». '
      : result.source + ' предложил маршрут «' + result.route + '». '
    remember(job.id, 'recommendation_ready', note + result.reply, job.analysisNumber)

    const auto = settings().autoDispatch
    const step = nextStep(result, auto)
    if (step.kind !== 'review') {
      applyDispatchDecision(job.id, step, { kind: 'agent', name: result.source })
      return
    }
    if (step.subject === 'question') {
      remember(
        job.id,
        'dispatcher_question_wait',
        'Автодиспетчер выключен. Диспетчеру предстоит проверить вопрос автору. ' + result.reason,
      )
      return
    }
    const reason = auto
      ? 'Агент запросил ручную проверку. '
      : 'Автодиспетчер выключен. Требуется решение диспетчера. '
    remember(
      job.id,
      'dispatcher_route_wait',
      reason + result.reason,
      null,
      null,
      auto ? { speaker: 'agent', text: 'Передаю заявку диспетчеру. ' + result.reason } : undefined,
    )
  })
}
