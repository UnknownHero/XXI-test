import type { DatabaseSync } from 'node:sqlite'
import { getDb } from './connection.ts'
export { getDb, openDatabase, transaction } from './connection.ts'
export { clinics } from '../../domain/clinics.ts'

import type { HistoryItem } from '../../domain/ticket-card.ts'
import type { Phase } from '../../domain/ticket.ts'
export type { Phase } from '../../domain/ticket.ts'

export function displayNumber(seq: number | bigint) {
  return 'E' + String(seq).padStart(2, '0')
}

// The caller holds BEGIN IMMEDIATE until both the ticket/chat and its registry row exist.
export function nextInboxSequence(db: DatabaseSync) {
  if (!db.isTransaction) throw new Error('Для резервирования номера нужна транзакция.')
  const last = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='inbox_entries'").get()
  let next = Number(last?.seq ?? 0) + 1
  const existing = db.prepare('SELECT 1 FROM tickets WHERE id=?')
  while (existing.get(displayNumber(next))) next++
  return next
}

// Called inside the same transaction as the action that produced this event.
export function remember(
  id: string,
  phase: Phase,
  note: string,
  attempt: number | null = null,
  nextAttemptAt: string | null = null,
  message?: Partial<Pick<HistoryItem, 'speaker' | 'text' | 'recipient' | 'senderId'>>,
) {
  const db = getDb()
  const at = new Date().toISOString()
  db.prepare(
    'INSERT INTO ticket_history(ticketId,at,status,note,attempt,nextAttemptAt,speaker,text,recipient,senderId) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(
    id,
    at,
    phase,
    note,
    attempt,
    nextAttemptAt,
    message?.speaker ?? null,
    message?.text ?? null,
    message?.recipient ?? null,
    message?.senderId ?? null,
  )
  db.prepare('UPDATE tickets SET phase=?,updatedAt=? WHERE id=?').run(phase, at, id)
}
