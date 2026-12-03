export const serviceSql = {
  prior: 'SELECT signature FROM service_reply_receipts WHERE ticketId=? AND actor=? AND event=?',
  message:
    "INSERT INTO ticket_history(ticketId,at,status,note,speaker,text) VALUES(?,?,'service_message',?,'service',?)",
  touch: 'UPDATE tickets SET updatedAt=? WHERE id=?',
  record: 'INSERT INTO service_reply_receipts(ticketId,actor,event,signature) VALUES(?,?,?,?)',
} as const
export const supplementSql = {
  message: 'INSERT INTO ticket_history(ticketId,at,status,note,speaker,text) VALUES(?,?,?,?,?,?)',
  ticket: 'SELECT author,text,status,currentQuestion FROM tickets WHERE id=?',
  opened: "SELECT 1 FROM delivered_supplement_receipts WHERE ticket_id=? AND event_key='open'",
  begin: "INSERT INTO delivered_supplement_receipts VALUES(?,'open',0,'')",
  ask: 'UPDATE tickets SET currentQuestion=?,fieldState=?,updatedAt=? WHERE id=?',
  previous:
    'SELECT revision,content FROM delivered_supplement_receipts WHERE ticket_id=? AND event_key=?',
  receipt: 'INSERT INTO delivered_supplement_receipts VALUES(?,?,?,?)',
  answer: 'UPDATE tickets SET currentQuestion=?,fieldState=?,text=?,updatedAt=? WHERE id=?',
} as const
