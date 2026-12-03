import type { DispatchRepository } from '../../../domain/repositories.ts'
import { storedTemplateSchema } from '../../../domain/template-schema.ts'
import { EngineError } from '../../../engine/errors.ts'
import { getDb, writeConnection } from '../connection.ts'
import { enqueueDelivery } from '../outbox.ts'

export const dispatch: DispatchRepository = {
  readContext(id) {
    const row = getDb()
      .prepare(
        `SELECT t.originalText, coalesce(t.fieldState,k.template) AS template,
      (SELECT h.text FROM ticket_history h WHERE h.ticketId=t.id AND h.status='question_sent'
        AND h.text IS NOT NULL ORDER BY h.sequence DESC LIMIT 1) AS question,
      (SELECT h.text FROM ticket_history h WHERE h.ticketId=t.id AND h.status='author_replied'
        AND h.text IS NOT NULL ORDER BY h.sequence DESC LIMIT 1) AS answer
      FROM tickets t LEFT JOIN inbox_entries i ON i.ticket_id=t.id
      LEFT JOIN chat_knowledge k ON k.chat_id=i.chat_id WHERE t.id=?`,
      )
      .get(id)
    if (!row) throw new Error('Не найдена зарегистрированная заявка.')
    return {
      originalText: String(row.originalText),
      template: storedTemplateSchema.parse(row.template),
      question: typeof row.question === 'string' ? row.question : null,
      answer: typeof row.answer === 'string' ? row.answer : null,
    }
  },
  saveRecommendation(id, { result, state }) {
    writeConnection()
      .prepare(
        `UPDATE tickets SET status='review',suggestion=?,reply=?,suggestionSource=?,
      suggestedResponder=?,fieldState=?,leaseUntil=0,leaseToken=NULL,dueAt=0,lastError=NULL,updatedAt=? WHERE id=?`,
      )
      .run(
        result.route,
        result.reply,
        result.source,
        result.responder,
        state ? JSON.stringify(state) : null,
        new Date().toISOString(),
        id,
      )
  },
  recordDecision(id, decision, decidedBy, expectedVersion) {
    const db = writeConnection(),
      at = new Date().toISOString(),
      deliver = decision.kind === 'deliver'
    // The status can return to review after a clarification. Match the version the employee saw;
    // an automatic decision already owns the recommendation's transaction and lease.
    const row = db
      .prepare(
        `UPDATE tickets SET status=?,route=?,currentQuestion=?,dueAt=0,lastError=NULL,updatedAt=?
      WHERE id=? AND status='review' AND (? IS NULL OR decisionVersion=?) RETURNING author,clinic`,
      )
      .get(
        deliver ? 'queued' : 'requested_info',
        deliver ? decision.service : null,
        deliver ? null : decision.question,
        at,
        id,
        expectedVersion ?? null,
        expectedVersion ?? null,
      )
    if (!row) {
      if (!db.prepare('SELECT 1 FROM tickets WHERE id=?').get(id))
        throw new EngineError(404, 'Заявка недоступна в этом кабинете.')
      throw new EngineError(
        409,
        'Заявка уже обработана, изменилась или ещё не готова. Обновите карточку.',
      )
    }
    db.prepare(
      `INSERT INTO dispatch_decisions(ticket_id,decided_at,decided_by,suggestion,suggestion_source,selected,note)
      SELECT id,?,?,suggestion,suggestionSource,?,? FROM tickets WHERE id=?`,
    ).run(
      at,
      decidedBy,
      deliver ? decision.service : 'Уточнение',
      deliver ? decision.note : decision.question,
      id,
    )
    if (deliver) enqueueDelivery(id)
    return { author: String(row.author), clinic: String(row.clinic) }
  },
  clarify(id, text) {
    writeConnection()
      .prepare(
        `UPDATE tickets SET text=?,status=CASE WHEN manual=1 THEN 'review' ELSE 'registered' END,
      currentQuestion=NULL,suggestion=NULL,suggestedResponder=NULL,suggestionSource=NULL,analysisAttempts=0,
      reply=NULL,route=NULL,dueAt=0,lastError=NULL,updatedAt=? WHERE id=?`,
      )
      .run(text, new Date().toISOString(), id)
  },
  advanceService(id, next) {
    writeConnection()
      .prepare('UPDATE tickets SET status=?,updatedAt=? WHERE id=?')
      .run(next, new Date().toISOString(), id)
  },
}
