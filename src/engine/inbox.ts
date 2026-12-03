import { EngineError, requireActor, ticketPhaseSql, ticketScope, type Status } from './api'
import { settings } from './telemetry'
import { displayNumber, getDb, type Phase } from './db'

export type InboxItem = {
  kind: 'chat' | 'ticket'
  id: string
  number: string
  title: string
  clinic: string
  status: Status | 'draft' | 'chat_pending' | 'chat_error'
  agentPaused?: boolean
  lastError?: string | null
  phase?: Phase
}

export function listInbox(
  actorId: string,
  cursor?: string | null,
  limit = 20,
): {
  items: InboxItem[]
  nextCursor: string | null
} {
  const actor = requireActor(actorId)
  const before = cursor == null ? Number.MAX_SAFE_INTEGER : Number(cursor)
  if (
    (cursor != null && !/^[1-9]\d*$/.test(cursor)) ||
    !Number.isSafeInteger(before) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new EngineError(400, 'Неверные параметры страницы.')
  const scope = ticketScope(actor)
  const paused = !settings().agentEnabled
  const rows = getDb()
    .prepare(
      `
    SELECT i.seq,'ticket' AS kind,tickets.id,tickets.clinic,tickets.status,${ticketPhaseSql} AS phase,tickets.lastError AS lastError,
      coalesce(c.title,substr(replace(tickets.originalText,char(10),' '),1,72)) AS title
    FROM inbox_entries i JOIN tickets ON tickets.id=i.ticket_id LEFT JOIN chats c ON c.id=i.chat_id
    WHERE i.seq < ? AND ${scope.where}
    UNION ALL
    SELECT i.seq,'chat',c.id,c.clinic,CASE WHEN p.error IS NOT NULL THEN 'chat_error'
      WHEN p.chat_id IS NOT NULL THEN 'chat_pending' ELSE 'draft' END,NULL,p.error,c.title
    FROM inbox_entries i JOIN chats c ON c.id=i.chat_id LEFT JOIN chat_pending p ON p.chat_id=c.id
    WHERE i.seq < ? AND i.ticket_id IS NULL AND ((c.owner=? AND c.clinic=?) OR
      (?=1 AND EXISTS(SELECT 1 FROM chat_messages sent WHERE sent.chat_id=c.id AND sent.role='user')))
    ORDER BY seq DESC LIMIT ?
  `,
    )
    .all(before, ...scope.args, before, actor.id, actor.clinic, actor.role === 'dispatcher' ? 1 : 0, limit + 1)
  const items = rows.slice(0, limit).map((row) => {
    const { seq, phase, ...fields } = row
    return {
      ...fields,
      agentPaused: paused && (fields.kind === 'chat' || fields.status === 'registered'),
      number: displayNumber(Number(seq)),
      ...(phase ? { phase } : {}),
    } as InboxItem
  })
  return { items, nextCursor: rows.length > limit ? String(rows[limit - 1].seq) : null }
}
