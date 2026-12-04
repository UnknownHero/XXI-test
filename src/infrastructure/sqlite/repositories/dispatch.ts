import type { DispatchRepository } from '../../../domain/repositories.ts'
import { storedTemplateSchema } from '../../../domain/template-schema.ts'
import { EngineError } from '../../../engine/errors.ts'
import { getDb, writeConnection } from '../connection.ts'
import { enqueueDelivery } from '../outbox.ts'

const resetAnalysis = `currentQuestion=NULL,suggestion=NULL,suggestedResponder=NULL,suggestionSource=NULL,
  analysisAttempts=0,reply=NULL,route=NULL,dueAt=0,lastError=NULL,leaseToken=NULL,leaseUntil=0`
const beforeDelivery = `attempts=0 AND NOT EXISTS (SELECT 1 FROM delivery_outbox WHERE ticket_id=tickets.id)`

export const dispatch: DispatchRepository = {
  readContext(id) {
    const row = getDb()
      .prepare(
        `SELECT t.originalText, CASE WHEN json_extract(t.fieldState,'$.assignedQuestion') IS NOT NULL
          THEN k.template ELSE coalesce(t.fieldState,k.template) END AS template,
      (SELECT CASE WHEN p.status='question_sent' THEN p.text END FROM ticket_history p
        WHERE p.ticketId=t.id AND p.status IN ('question_sent','author_replied','agent_delegated')
          AND p.sequence < (SELECT max(a.sequence) FROM ticket_history a
            WHERE a.ticketId=t.id AND a.status='author_replied')
        ORDER BY p.sequence DESC LIMIT 1) AS question,
      (SELECT h.text FROM ticket_history h WHERE h.ticketId=t.id AND h.status='author_replied'
        AND h.text IS NOT NULL ORDER BY h.sequence DESC LIMIT 1) AS answer,
      (SELECT CASE WHEN h.status='agent_delegated' THEN h.text END FROM ticket_history h
        WHERE h.ticketId=t.id AND h.status IN ('agent_delegated','author_replied')
        ORDER BY h.sequence DESC LIMIT 1) AS instruction
      FROM tickets t LEFT JOIN inbox_entries i ON i.ticket_id=t.id
      LEFT JOIN chat_knowledge k ON k.chat_id=i.chat_id WHERE t.id=?`,
      )
      .get(id)
    if (!row) throw new Error('Не найдена зарегистрированная заявка.')
    return {
      originalText: String(row.originalText),
      dispatcherInstruction:
        typeof row.instruction === 'string' && row.instruction ? row.instruction : undefined,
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
        'Заявка уже обработана, изменилась или ещё не готова. Обновите заявку.',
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
  delegate(id, text, eventId, expectedVersion, senderId) {
    const db = writeConnection()
    // Quote the opaque event ID so a separator in the key cannot alias another receipt.
    const prefix = 'delegate:' + JSON.stringify(eventId) + ':'
    const key = prefix + expectedVersion
    const old = db
      .prepare(
        `SELECT messageKey,text,senderId FROM ticket_history
      WHERE ticketId=? AND status='agent_delegated' AND substr(messageKey,1,length(?))=?`,
      )
      .get(id, prefix, prefix)
    if (old) {
      if (old.messageKey !== key || old.text !== text || old.senderId !== senderId)
        throw new EngineError(409, 'Ключ передачи уже использован для другого действия.')
      return false
    }
    const at = new Date().toISOString()
    const updated = db
      .prepare(
        `UPDATE tickets SET status='registered',manual=0,dispatcherClaimed=0,
      ${resetAnalysis},updatedAt=? WHERE id=? AND decisionVersion=? AND status IN ('review','requested_info')
      AND ${beforeDelivery}`,
      )
      .run(at, id, expectedVersion)
    if (!updated.changes)
      throw new EngineError(409, 'Заявка изменилась или недоступна для передачи агенту.')
    db.prepare(
      `INSERT INTO ticket_history(ticketId,at,status,note,speaker,recipient,senderId,text,messageKey)
      VALUES(?,?,'agent_delegated','Диспетчер передал заявку агенту.','dispatcher','agent',?,?,?)`,
    ).run(id, at, senderId, text, key)
    return true
  },
  clarify(id, text, toAgent = false) {
    const updated = writeConnection()
      .prepare(
        `UPDATE tickets SET text=?,${toAgent ? 'manual=0,dispatcherClaimed=0,' : ''}
      status=CASE WHEN manual=1 AND ?=0 THEN 'review' ELSE 'registered' END,
      ${resetAnalysis},updatedAt=? WHERE id=? AND status='requested_info' ${toAgent ? 'AND ' + beforeDelivery : ''}`,
      )
      .run(text, Number(toAgent), new Date().toISOString(), id)
    if (!updated.changes) throw new EngineError(409, 'Для этой заявки уточнение недоступно.')
  },
  advanceService(id, next) {
    writeConnection()
      .prepare('UPDATE tickets SET status=?,updatedAt=? WHERE id=?')
      .run(next, new Date().toISOString(), id)
  },
}
