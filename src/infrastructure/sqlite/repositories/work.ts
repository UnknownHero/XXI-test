import { getDb, writeConnection } from '../connection.ts'

/** Worker checkpoints. Mutations run under the use case's lease/transaction, never during HTTP. */
export const work = {
  ownsAnalysis(id: string, token: string) {
    return !!getDb()
      .prepare("SELECT 1 FROM tickets WHERE id=? AND leaseToken=? AND status='registered'")
      .get(id, token)
  },
  block(id: string, reason: string) {
    writeConnection()
      .prepare('UPDATE tickets SET leaseUntil=0,leaseToken=NULL,dueAt=0,lastError=? WHERE id=?')
      .run(reason, id)
  },
  defer(id: string, dueAt: number, reason: string) {
    writeConnection()
      .prepare(
        'UPDATE tickets SET leaseUntil=0,leaseToken=NULL,dueAt=?,lastError=?,updatedAt=? WHERE id=?',
      )
      .run(dueAt, reason, new Date().toISOString(), id)
  },
  resumeReconciled(id: string, attempt: number) {
    return (
      writeConnection()
        .prepare(
          `UPDATE tickets SET dueAt=0,lastError=NULL WHERE id=? AND status='queued'
      AND phase IN ('delivery_conflict','delivery_blocked') AND leaseToken IS NULL AND attempts=?`,
        )
        .run(id, attempt).changes === 1
    )
  },
  expediteDelayed(now: number) {
    // RETURNING names exactly the tickets whose schedule changed; blocked deliveries stay blocked.
    return writeConnection()
      .prepare(
        `UPDATE tickets SET dueAt=0 WHERE status='queued'
      AND coalesce(phase,'') NOT IN ('delivery_conflict','delivery_blocked') AND dueAt>0 AND leaseUntil<=? RETURNING id`,
      )
      .all(now)
      .map((row) => String(row.id))
  },
}
