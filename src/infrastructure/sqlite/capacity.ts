import { getDb } from './connection.ts'

export const maxConcurrentJobs = 2

// Both chat turns and ticket jobs claim a slot under the same BEGIN IMMEDIATE.
export function hasFreeSlot(now: number): boolean {
  const db = getDb()
  if (!db.isTransaction) throw new Error('Проверка свободного слота требует транзакции.')
  const row = db
    .prepare(
      `
    SELECT (SELECT count(*) FROM tickets WHERE leaseUntil > ?) +
           (SELECT count(*) FROM chat_pending WHERE lease_until > ?) AS active
  `,
    )
    .get(now, now)
  return Number(row!.active) < maxConcurrentJobs
}
