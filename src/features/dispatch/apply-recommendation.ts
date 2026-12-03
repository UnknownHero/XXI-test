import { enqueueTicketProposal } from '../knowledge/proposal-outbox.ts'
import { remember } from '../../engine/db.ts'
import { settings } from '../../engine/telemetry.ts'
import { withLease, type Job } from '../processing/lease.ts'
import { applyDispatchDecision } from './decision.ts'
import { nextStep, type TicketAnalysis } from '../../domain/dispatch.ts'
import { dispatch } from '../../infrastructure/sqlite/repositories/dispatch.ts'

export function applyRecommendation(job: Job, analysis: TicketAnalysis) {
  const { model, result, state, proposed } = analysis
  withLease(job, () => {
    if (proposed) enqueueTicketProposal(job.id, proposed)
    dispatch.saveRecommendation(job.id, { result, state })
    const changed = model.route !== result.route || model.responder !== result.responder
    const note = changed
      ? result.source +
        ' предложил «' +
        model.route +
        '». После проверки полей выбран маршрут «' +
        result.route +
        '». '
      : result.source + ' предложил маршрут «' + result.route + '». '
    const auto = settings().autoDispatch
    const step = nextStep(result, auto)
    remember(
      job.id,
      'recommendation_ready',
      note + (step.kind === 'deliver' ? result.reason : result.reply),
      job.analysisNumber,
      null,
      step.kind === 'review' && !auto
        ? { speaker: 'agent', senderId: 'auto', recipient: 'dispatcher', text: result.reply }
        : undefined,
    )
    if (step.kind !== 'review') {
      applyDispatchDecision(job.id, step, {
        kind: 'agent',
        name: result.source,
        reply: result.reply,
      })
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
      auto
        ? {
            speaker: 'agent',
            senderId: 'auto',
            recipient: 'dispatcher',
            text: result.reply,
          }
        : undefined,
    )
  })
}
