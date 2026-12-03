export const workerSql = {
  ownsAnalysis: "SELECT 1 FROM tickets WHERE id=? AND leaseToken=? AND status='registered'",
  block: 'UPDATE tickets SET leaseUntil=0,leaseToken=NULL,dueAt=0,lastError=? WHERE id=?',
  defer:
    'UPDATE tickets SET leaseUntil=0,leaseToken=NULL,dueAt=?,lastError=?,updatedAt=? WHERE id=?',
  reconcile: `UPDATE tickets SET dueAt=0,lastError=NULL WHERE id=? AND status='queued'
    AND phase IN ('delivery_conflict','delivery_blocked') AND leaseToken IS NULL AND attempts=?`,
  delayed: `SELECT id FROM tickets WHERE status='queued' AND coalesce(phase,'') NOT IN ('delivery_conflict','delivery_blocked')
    AND dueAt>0 AND leaseUntil<=?`,
  expedite: 'UPDATE tickets SET dueAt=0 WHERE id=?',
} as const
