// Rows written by earlier releases have no phase. Infer their current waiting
// state from the live ticket, keeping the historical timestamps and notes intact.
export const oldQuestionMarker = 'запросил(а) уточнение. '
const expired = "leaseToken IS NOT NULL AND leaseUntil <= CAST(unixepoch('subsec')*1000 AS INTEGER)"
export const ticketPhaseSql = `CASE
    WHEN status IN ('registered','queued') AND ${expired}
      THEN CASE status WHEN 'registered' THEN 'analysis_retry' ELSE 'delivery_retry' END
    WHEN phase IS NOT NULL THEN phase
    WHEN status='registered' THEN CASE
      WHEN leaseToken IS NOT NULL THEN 'analysis_started'
      WHEN lastError IS NOT NULL THEN 'analysis_retry'
      WHEN EXISTS (SELECT 1 FROM ticket_history h WHERE h.ticketId=tickets.id AND h.status='registered'
                   AND instr(h.note,' добавил(а) уточнение: ')>0) THEN 'reanalysis_wait'
      ELSE 'analysis_wait' END
    WHEN status='review' THEN CASE suggestion WHEN 'Уточнение' THEN 'dispatcher_question_wait' ELSE 'dispatcher_route_wait' END
    WHEN status='requested_info' THEN 'author_wait'
    WHEN status='queued' THEN CASE WHEN leaseToken IS NOT NULL THEN 'delivery_started'
      WHEN lastError IS NOT NULL AND dueAt>0 THEN 'delivery_retry' ELSE 'delivery_wait' END
    WHEN status='delivered' THEN 'service_wait'
    ELSE status END`
export const currentQuestionSql = `CASE WHEN status='requested_info' THEN COALESCE(currentQuestion,(
    SELECT substr(h.note,instr(h.note,'${oldQuestionMarker}')+length('${oldQuestionMarker}'))
    FROM ticket_history h WHERE h.ticketId=tickets.id AND h.status='requested_info'
      AND instr(h.note,'${oldQuestionMarker}')>0 ORDER BY h.sequence DESC LIMIT 1)) WHEN status IN ('delivered','in_progress') THEN currentQuestion END`

export const ticketTitleSql =
  "COALESCE(chat.title, substr(replace(tickets.originalText, char(10), ' '), 1, 72))"
export const ticketRegistrySql = 'tickets JOIN inbox_entries entry ON entry.ticket_id = tickets.id'

export const receiptColumns = `
  printf('E%02d', entry.seq) AS number,
  tickets.eventId, tickets.clinic, tickets.createdAt, tickets.status, tickets.decisionVersion, tickets.suggestionSource,
  (SELECT d.decided_by FROM dispatch_decisions d WHERE d.ticket_id=tickets.id ORDER BY d.sequence DESC LIMIT 1) AS decidedBy,
  ${ticketPhaseSql} AS phase, tickets.route, tickets.suggestion, tickets.reply,
  ${currentQuestionSql} AS currentQuestion`

export const cardColumns = `
  ${receiptColumns}, tickets.id, tickets.author, tickets.originalText, tickets.text,
  tickets.manual, tickets.requestedService, tickets.dispatcherClaimed, tickets.suggestedResponder,
  tickets.attempts, tickets.lastError, tickets.updatedAt,
  ${ticketTitleSql} AS title, COALESCE(tickets.fieldState, knowledge.template) AS template,
  CASE WHEN status='requested_info' OR (status IN ('delivered','in_progress') AND currentQuestion IS NOT NULL)
    THEN (SELECT MAX(h.sequence) FROM ticket_history h
    WHERE h.ticketId=tickets.id AND h.status IN ('question_sent','requested_info')) END AS questionRevision,
  CASE WHEN status IN ('registered','queued') AND ${expired}
    THEN strftime('%Y-%m-%dT%H:%M:%fZ',leaseUntil/1000.0,'unixepoch')
    WHEN status IN ('registered','queued') AND dueAt>0 AND leaseToken IS NULL
    THEN strftime('%Y-%m-%dT%H:%M:%fZ',dueAt/1000.0,'unixepoch') END AS nextAttemptAt`

export const cardTables = `${ticketRegistrySql}
  LEFT JOIN chats chat ON chat.id = entry.chat_id
  LEFT JOIN chat_knowledge knowledge ON knowledge.chat_id = entry.chat_id`
