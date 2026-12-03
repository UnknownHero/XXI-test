import { readFileSync } from 'node:fs'
import { needRole } from '../../features/access/accounts.ts'
import { getDb } from './connection.ts'

export function report(actorId: string) {
  needRole(actorId, 'dispatcher')
  return getDb()
    .prepare(readFileSync('report.sql', 'utf8'))
    .all()
    .map((row) => ({ clinic: String(row.clinic), pending: Number(row.pending) }))
}
