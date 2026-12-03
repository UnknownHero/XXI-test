import { z } from 'zod'
import { phases, statuses } from '../../domain/ticket.ts'
import { requireActor } from '../../features/access/accounts.ts'
import { ticketScope } from './scope.ts'
import { ticketPhaseSql, ticketRegistrySql, ticketTitleSql } from './queries/projection.ts'
import { EngineError } from '../../engine/errors.ts'
import { settings } from '../../engine/telemetry.ts'
import { displayNumber, getDb } from './ledger.ts'

import type { InboxItem } from '../../domain/inbox.ts'
export type { InboxItem } from '../../domain/inbox.ts'

const inboxRow = z.object({
  seq: z.int().positive(),
  kind: z.enum(['chat', 'ticket']),
  id: z.string(),
  clinic: z.string(),
  title: z.string(),
  lastError: z.string().nullable(),
  status: z.enum([...statuses, 'draft', 'chat_pending', 'chat_error']),
  phase: z.enum(phases).nullable(),
})

export function listInbox(
  actorId: string,
  cursor?: string | null,
  limit = 20,
): { items: InboxItem[]; nextCursor: string | null } {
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
    SELECT entry.seq, 'ticket' AS kind, tickets.id, tickets.clinic, tickets.status,
      ${ticketPhaseSql} AS phase, tickets.lastError, ${ticketTitleSql} AS title
    FROM ${ticketRegistrySql} LEFT JOIN chats chat ON chat.id = entry.chat_id
    WHERE entry.seq < ? AND ${scope.where}
    UNION ALL
    SELECT entry.seq, 'chat', chat.id, chat.clinic,
      CASE WHEN pending.error IS NOT NULL THEN 'chat_error'
           WHEN pending.chat_id IS NOT NULL THEN 'chat_pending' ELSE 'draft' END,
      NULL, pending.error, chat.title
    FROM inbox_entries entry JOIN chats chat ON chat.id = entry.chat_id
      LEFT JOIN chat_pending pending ON pending.chat_id = chat.id
    WHERE entry.seq < ? AND entry.ticket_id IS NULL AND (
      (chat.owner = ? AND chat.clinic = ?) OR
      (? = 1 AND EXISTS (SELECT 1 FROM chat_messages sent WHERE sent.chat_id = chat.id AND sent.role = 'user'))
    )
    ORDER BY seq DESC LIMIT ?
  `,
    )
    .all(
      before,
      ...scope.args,
      before,
      actor.id,
      actor.clinic,
      actor.role === 'dispatcher' ? 1 : 0,
      limit + 1,
    )

  const page = rows.slice(0, limit).map((row) => inboxRow.parse(row))
  const items = page.map(({ seq, phase, ...item }) => ({
    ...item,
    number: displayNumber(seq),
    agentPaused: paused && (item.kind === 'chat' || item.status === 'registered'),
    ...(phase && { phase }),
  }))
  return { items, nextCursor: rows.length > limit ? String(page[limit - 1].seq) : null }
}
