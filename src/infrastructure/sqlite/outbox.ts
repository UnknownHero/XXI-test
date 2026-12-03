import { taskSchema } from '../../domain/delivery.ts'
import { getDb } from './connection.ts'

/** Called in the same transaction that chooses the service, before any HTTP. */
export function enqueueDelivery(id: string) {
  const db = getDb()
  if (!db.isTransaction) throw new Error('Постановка на доставку требует транзакции.')
  const row = db
    .prepare(
      `INSERT INTO delivery_outbox(ticket_id,clinic,text,route)
    SELECT id,clinic,text,route FROM tickets WHERE id=? AND status='queued'`,
    )
    .run(id)
  if (row.changes !== 1) throw new Error('Для поручения требуется назначенная заявка.')
}

export function pendingTask(id: string) {
  const row = getDb()
    .prepare(
      `SELECT ticket_id,clinic,text,route FROM delivery_outbox
    WHERE ticket_id=? AND acknowledged=0`,
    )
    .get(id)
  return taskSchema.parse(row)
}

/** Called only after acceptance by the receiver and validation of the worker lease. */
export function acknowledgeDelivery(id: string, at: string) {
  const db = getDb()
  if (!db.isTransaction) throw new Error('Подтверждение доставки требует транзакции.')
  const ack = db
    .prepare(
      `UPDATE delivery_outbox SET acknowledged=1,acknowledged_at=?
    WHERE ticket_id=? AND acknowledged=0`,
    )
    .run(at, id)
  if (ack.changes !== 1) throw new Error('Не найдена ожидающая доставка.')
  db.prepare(
    `UPDATE tickets SET status='delivered',leaseUntil=0,leaseToken=NULL,dueAt=0,lastError=NULL,updatedAt=?
    WHERE id=?`,
  ).run(at, id)
}

/** The dispatcher may withdraw an assignment only before its first HTTP attempt. */
export function withdrawUnattemptedDelivery(id: string) {
  const db = getDb()
  if (!db.isTransaction) throw new Error('Отзыв поручения требует транзакции.')
  db.prepare(
    `DELETE FROM delivery_outbox WHERE ticket_id=? AND acknowledged=0
    AND EXISTS (SELECT 1 FROM tickets WHERE id=? AND status='queued' AND attempts=0)`,
  ).run(id, id)
}
