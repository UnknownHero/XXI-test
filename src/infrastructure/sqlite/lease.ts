import { hasFreeSlot } from './capacity.ts'
import { randomUUID } from 'node:crypto'
import { leaseDuration } from '../../features/processing/config.ts'
import { getDb, remember, transaction } from './ledger.ts'
import { pausedMessage, settings } from '../../engine/telemetry.ts'

import type { Job } from '../../domain/work.ts'
export type { Job } from '../../domain/work.ts'
export function claim(): Job | null {
  return transaction(() => {
    const db = getDb()
    const now = Date.now()
    if (!hasFreeSlot(now)) return null
    const config = settings()
    const row = db
      .prepare(
        `SELECT id,clinic,text,route,status,reply,attempts,analysisAttempts,leaseToken FROM tickets
      WHERE ((status='queued' AND coalesce(phase,'') NOT IN ('delivery_conflict','delivery_blocked')) OR (?=1 AND (status='registered' OR (?=1 AND status='review'
        AND manual=0 AND suggestedResponder IS NULL AND suggestion='Уточнение'
        AND (phase IS NULL OR phase='dispatcher_question_wait'))))) AND dueAt<=? AND leaseUntil<=?
      ORDER BY dueAt,createdAt,rowid LIMIT 1`,
      )
      .get(config.agentEnabled ? 1 : 0, config.autoDispatch ? 1 : 0, now, now)
    if (!row) return null
    if (row.status === 'review') {
      db.prepare(
        "UPDATE tickets SET status='registered',currentQuestion=NULL,suggestion=NULL,reply=NULL,suggestionSource=NULL WHERE id=?",
      ).run(row.id)
      remember(
        String(row.id),
        'reanalysis_wait',
        'Старая рекомендация не указывала адресата. Заявка принята на повторный разбор.' +
          (row.reply ? ' Прежний текст: ' + row.reply : ''),
      )
      row.status = 'registered'
    }
    const token = process.pid + ':' + randomUUID()
    const attempts = Number(row.attempts) + (row.status === 'queued' ? 1 : 0)
    const analysisAttempts = Number(row.analysisAttempts) + (row.status === 'registered' ? 1 : 0)
    const analysis = row.status === 'registered'
    const id = String(row.id)
    // analysisAttempts controls backoff for the current text version. The history
    // number also spans a clarification cycle and remains meaningful after recovery.
    const previousAnalysis = analysis
      ? Math.max(
          Number(row.analysisAttempts),
          Number(
            db
              .prepare(
                "SELECT MAX(attempt) AS n FROM ticket_history WHERE ticketId=? AND status='analysis_started'",
              )
              .get(id)!.n ?? 0,
          ),
        )
      : 0
    const analysisNumber = previousAnalysis + (analysis ? 1 : 0)
    if (row.leaseToken) {
      const previous = analysis ? previousAnalysis : Number(row.attempts)
      remember(
        id,
        analysis ? 'analysis_retry' : 'delivery_retry',
        'Срок предыдущей аренды истёк. Результат попытки не зафиксирован. Обработка возобновлена.',
        previous || null,
        new Date(now).toISOString(),
      )
    }
    const ttl = leaseDuration(analysis)
    db.prepare(
      `UPDATE tickets SET leaseToken=?,leaseUntil=?,attempts=?,analysisAttempts=?,dueAt=0,
        lastError=CASE WHEN lastError=? THEN NULL ELSE lastError END WHERE id=?`,
    ).run(token, now + ttl, attempts, analysisAttempts, pausedMessage, row.id)
    const number = analysis ? analysisNumber : attempts
    remember(
      id,
      analysis ? 'analysis_started' : 'delivery_started',
      (analysis
        ? 'Обработчик начал разбор.'
        : 'Обработчик начал отправку в очередь «' + row.route + '».') +
        ' Попытка №' +
        number +
        '.',
      number,
    )
    return {
      id,
      clinic: String(row.clinic),
      text: String(row.text),
      route: typeof row.route === 'string' ? row.route : null,
      status: row.status === 'queued' ? 'queued' : 'registered',
      leaseToken: token,
      attempts,
      analysisAttempts,
      analysisNumber,
    }
  })
}
export function withLease(job: Job, action: () => void) {
  transaction(() => {
    const current = getDb()
      .prepare('SELECT id FROM tickets WHERE id=? AND leaseToken=? AND status=?')
      .get(job.id, job.leaseToken, job.status)
    if (current) action()
  })
}
