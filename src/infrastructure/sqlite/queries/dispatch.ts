export const dispatchSql = {
  context: `SELECT t.originalText, coalesce(t.fieldState, k.template) AS template,
      (SELECT h.text FROM ticket_history h WHERE h.ticketId=t.id AND h.status='question_sent'
         AND h.text IS NOT NULL ORDER BY h.sequence DESC LIMIT 1) AS question,
      (SELECT h.text FROM ticket_history h WHERE h.ticketId=t.id AND h.status='author_replied'
         AND h.text IS NOT NULL ORDER BY h.sequence DESC LIMIT 1) AS answer
    FROM tickets t LEFT JOIN inbox_entries i ON i.ticket_id = t.id
      LEFT JOIN chat_knowledge k ON k.chat_id = i.chat_id WHERE t.id = ?`,
  recommend: `UPDATE tickets SET status='review', suggestion=?, reply=?, suggestionSource=?,
    suggestedResponder=?, fieldState=?, leaseUntil=0, leaseToken=NULL, dueAt=0, lastError=NULL, updatedAt=? WHERE id=?`,
  decide: `UPDATE tickets SET status=?, route=?, currentQuestion=?, dueAt=0, lastError=NULL, updatedAt=?
    WHERE id=? AND status='review' AND (? IS NULL OR decisionVersion=?) RETURNING author, clinic`,
  recordDecision: `INSERT INTO dispatch_decisions(ticket_id,decided_at,decided_by,suggestion,suggestion_source,selected,note)
    SELECT id,?,?,suggestion,suggestionSource,?,? FROM tickets WHERE id=?`,
  exists: 'SELECT 1 FROM tickets WHERE id=?',
  clarify: `UPDATE tickets SET text=?,status=CASE WHEN manual=1 THEN 'review' ELSE 'registered' END,
    currentQuestion=NULL,suggestion=NULL,suggestedResponder=NULL,suggestionSource=NULL,analysisAttempts=0,
    reply=NULL,route=NULL,dueAt=0,lastError=NULL,updatedAt=? WHERE id=?`,
  advance: 'UPDATE tickets SET status=?,updatedAt=? WHERE id=?',
} as const
