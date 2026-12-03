export const conversationSql = {
  priorMessage: 'SELECT text FROM chat_messages WHERE chat_id=? AND event_key=?',
  rename: 'UPDATE chats SET title=? WHERE id=?',
  draft: 'SELECT draft FROM chats WHERE id=?',
  pend: `INSERT INTO chat_pending(chat_id,event_key,token,lease_until,retry_at,error) VALUES(?,?,?,?,?,?)
    ON CONFLICT(chat_id) DO UPDATE SET token=excluded.token,lease_until=excluded.lease_until,
      retry_at=excluded.retry_at,error=excluded.error`,
  retry: `UPDATE chat_pending SET lease_until=0,retries=retries+1,retry_at=?+min(300000,5000*(1<<min(retries,6))),error=?
    WHERE chat_id=? AND token=?`,
  finish: 'DELETE FROM chat_pending WHERE chat_id=? AND token=?',
  saveTemplate: `INSERT INTO chat_knowledge(chat_id,template) VALUES(?,?) ON CONFLICT(chat_id) DO UPDATE SET template=excluded.template`,
  propose: 'INSERT OR IGNORE INTO knowledge_outbox(id,proposal,chat_id) VALUES(?,?,?)',
  saveDraft: 'UPDATE chats SET title=?,draft=? WHERE id=?',
  next: `SELECT c.id,c.owner,p.event_key,m.text FROM chat_pending p
    JOIN chats c ON c.id=p.chat_id JOIN chat_messages m ON m.chat_id=p.chat_id AND m.event_key=p.event_key
    WHERE c.ticket_id IS NULL AND p.lease_until<=? AND p.retry_at<=? ORDER BY p.retry_at,m.seq LIMIT 1`,
  authorOfDraft: `SELECT owner FROM chats WHERE id=?
    AND EXISTS (SELECT 1 FROM chat_messages WHERE chat_id=chats.id AND role='user')`,
} as const
