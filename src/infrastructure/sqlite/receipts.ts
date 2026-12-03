import { displayNumber, getDb } from './ledger.ts'
import { EngineError } from '../../engine/errors.ts'
import { requireActor } from '../../features/access/accounts.ts'
import type { RequestReceipt } from '../../domain/ticket-card.ts'
import { ticketScope } from './scope.ts'
import { receiptColumns, ticketRegistrySql } from './queries/projection.ts'
import { receiptRow } from './rows.ts'

const selectReceipt = `SELECT tickets.id, ${receiptColumns}, delivery.acknowledged, delivery.acknowledged_at
  FROM ${ticketRegistrySql} LEFT JOIN delivery_outbox delivery ON delivery.ticket_id = tickets.id`

function sequence(number: string) {
  const seq = Number(number.slice(1))
  return Number.isSafeInteger(seq) && seq > 0 && displayNumber(seq) === number ? seq : null
}
function receiptOf(row: Record<string, unknown>): RequestReceipt {
  const { createdAt, ...fields } = receiptRow.parse(row)
  return {
    ...fields,
    registeredAt: createdAt,
    deliveryStatus: row.acknowledged === 1 ? 'delivered' : 'pending',
    acknowledgedAt: typeof row.acknowledged_at === 'string' ? row.acknowledged_at : null,
  }
}

/** A public number can address a UUID ticket in an upgraded database. Never look up an external event here. */
export function readRegistration(actorId: string, number: string) {
  const { where, args } = ticketScope(requireActor(actorId))
  const seq = sequence(number)
  const row =
    seq === null
      ? undefined
      : getDb()
          .prepare(`${selectReceipt} WHERE entry.seq=? AND ${where}`)
          .get(seq, ...args)
  if (!row) throw new EngineError(404, 'Заявка недоступна в этом кабинете.')
  return { id: String(row.id), receipt: receiptOf(row) }
}
export function getRequestReceipt(actorId: string, number: string) {
  return readRegistration(actorId, number).receipt
}
export function listReceipts(actorId: string, before: string | null, limit: number) {
  const { where, args } = ticketScope(requireActor(actorId))
  const cursor = before === null ? Number.MAX_SAFE_INTEGER : sequence(before)
  if (cursor === null || !Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new EngineError(400, 'Неверные параметры страницы.')
  const rows = getDb()
    .prepare(`${selectReceipt} WHERE entry.seq < ? AND ${where} ORDER BY entry.seq DESC LIMIT ?`)
    .all(cursor, ...args, limit + 1)
  const receipts = rows.slice(0, limit).map(receiptOf)
  return { receipts, next: rows.length > limit ? receipts[limit - 1].number : null }
}
