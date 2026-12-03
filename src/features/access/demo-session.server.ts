import { EngineError } from '../../engine/errors'
import { randomUUID } from 'node:crypto'
import { getCookie, setCookie, deleteCookie } from '@tanstack/react-start/server'
import { accounts } from './accounts'
import { removeSession, sessionOwner, storeSession } from '../../infrastructure/sqlite/sessions.ts'

const cookieName = 'clinic_desk_session'
const maxAge = 8 * 60 * 60

export function sessionActor() {
  const token = getCookie(cookieName)
  if (!token) return null
  const owner = sessionOwner(token, Date.now())
  return accounts().find((account) => account.id === owner) ?? null
}
export function endSession() {
  const token = getCookie(cookieName)
  if (token) removeSession(token)
  deleteCookie(cookieName, { path: '/' })
}
export function login(accountId: string) {
  const actor = accounts().find((a) => a.id === accountId)
  if (!actor) throw new EngineError(404, 'Сотрудник не найден')
  endSession()
  const token = randomUUID()
  const now = Date.now()
  storeSession(token, actor.id, now + maxAge * 1000, now)
  setCookie(cookieName, token, { httpOnly: true, sameSite: 'strict', path: '/', maxAge })
  return actor
}
