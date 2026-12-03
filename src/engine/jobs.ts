import { getDb, remember } from './db.ts'
import { flushProposal } from '../features/knowledge/proposal-outbox.ts'
import { analyzeTicket } from '../features/dispatch/analyze-ticket.ts'
import { applyRecommendation } from '../features/dispatch/apply-recommendation.ts'
import { workerSql } from '../infrastructure/sqlite/queries/worker.ts'
import { retryDelay } from '../domain/retry.ts'
import { DeliveryRejected } from '../features/delivery/queue-client.ts'
import { deliverTicket } from '../features/delivery/deliver-ticket.ts'
import { fixture, retryBase, withLease, type Job } from '../features/processing/lease.ts'

export { claim, sleep } from '../features/processing/lease.ts'

export async function execute(job: Job) {
  try {
    if (job.status === 'queued') return await deliverTicket(job)
    // A dispatcher can take over between a successful claim and execution.
    const active = getDb().prepare(workerSql.ownsAnalysis).get(job.id, job.leaseToken)
    if (!active) return
    const recommendation = await analyzeTicket(job)
    applyRecommendation(job, recommendation)
    if (recommendation.proposed && process.env.KNOWLEDGE_URL) await flushProposal()
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Ошибка обработки'
    const message =
      job.status === 'queued' && reason === 'fetch failed' ? 'Нет подтверждения от очереди' : reason
    withLease(job, () => {
      const db = getDb()
      if (job.status === 'queued' && error instanceof DeliveryRejected) {
        db.prepare(workerSql.block).run(error.message, job.id)
        remember(
          job.id,
          error.phase,
          error.message + ' Доставка приостановлена до сверки диспетчером.',
          job.attempts,
        )
        return
      }
      const analysis = job.status === 'registered'
      const base = analysis && !fixture ? 5000 : retryBase
      const tries = analysis ? job.analysisAttempts : job.attempts
      const delay = retryDelay(tries, base, analysis ? 300000 : 60000)
      const dueAt = Date.now() + delay
      const nextAttemptAt = new Date(dueAt).toISOString()
      db.prepare(workerSql.defer).run(dueAt, message, new Date().toISOString(), job.id)
      const number = analysis ? job.analysisNumber : job.attempts
      remember(
        job.id,
        analysis ? 'analysis_retry' : 'delivery_retry',
        'Попытка №' + number + ': ' + message + '. Повтор запланирован.',
        number,
        nextAttemptAt,
      )
    })
  }
}
