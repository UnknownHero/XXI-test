import { getDb, transaction } from './connection.ts'

export function sessionOwner(token: string, now: number) {
  return getDb()
    .prepare('SELECT actor FROM demo_sessions WHERE token=? AND expires>?')
    .get(token, now)?.actor
}
export function removeSession(token: string) {
  getDb().prepare('DELETE FROM demo_sessions WHERE token=?').run(token)
}
export function storeSession(token: string, actor: string, expires: number, now: number) {
  transaction(() => {
    const db = getDb()
    db.prepare('DELETE FROM demo_sessions WHERE expires<=?').run(now)
    db.prepare('INSERT INTO demo_sessions(token,actor,expires) VALUES(?,?,?)').run(
      token,
      actor,
      expires,
    )
  })
}
