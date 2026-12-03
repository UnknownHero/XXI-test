export const manualSql = {
  claimThread: 'UPDATE tickets SET dispatcherClaimed=1,updatedAt=? WHERE id=?',
  logClaim:
    "INSERT INTO ticket_history(ticketId,at,status,note) VALUES(?,?,'dispatcher_claimed',?)",
  takeOver: `UPDATE tickets SET manual=1,status='review',route=NULL,currentQuestion=NULL,
    leaseUntil=0,leaseToken=NULL,dueAt=0,lastError=NULL WHERE id=?`,
  claimReview: 'UPDATE tickets SET dispatcherClaimed=1 WHERE id=?',
  chat: 'SELECT ticket_id,owner,clinic FROM chats WHERE id=? AND (?=1 OR (owner=? AND clinic=?))',
  messages: "SELECT text FROM chat_messages WHERE chat_id=? AND role='user' ORDER BY seq",
  cancelTurn: 'DELETE FROM chat_pending WHERE chat_id=?',
  assistantMessage: "INSERT INTO chat_messages(chat_id,role,text) VALUES (?,'assistant',?)",
  systemSource: "INSERT INTO chat_message_sources(seq,source) VALUES (?,'system')",
  previousReply: 'SELECT text FROM ticket_history WHERE ticketId=? AND messageKey=?',
  reply: `INSERT INTO ticket_history(ticketId,at,status,note,speaker,text,messageKey)
    VALUES(?,?,'dispatcher_replied',?,'dispatcher',?,?)`,
  touch: 'UPDATE tickets SET updatedAt=? WHERE id=?',
} as const

export const formSql = {
  question:
    "SELECT MAX(sequence) AS n FROM ticket_history WHERE ticketId=? AND status IN ('question_sent','requested_info')",
  partial:
    'SELECT body FROM manual_form_partial WHERE actor=? AND kind=? AND target=? AND revision=?',
  receipt: 'SELECT hash,ticket_id FROM manual_form_receipts WHERE actor=? AND request_id=?',
  savePartial: `INSERT INTO manual_form_partial VALUES(?,?,?,?,?)
    ON CONFLICT(actor,kind,target) DO UPDATE SET revision=excluded.revision,body=excluded.body`,
  message: "INSERT INTO chat_messages(chat_id,role,text) VALUES(?,'user',?)",
  stopAnalysis: 'UPDATE tickets SET manual=1,leaseToken=NULL,leaseUntil=0 WHERE id=?',
  amend: 'UPDATE tickets SET text=? WHERE id=?',
  saveReceipt: 'INSERT INTO manual_form_receipts(actor,request_id,hash,ticket_id) VALUES(?,?,?,?)',
  clear: 'DELETE FROM manual_form_partial WHERE actor=? AND kind=? AND target=?',
} as const
