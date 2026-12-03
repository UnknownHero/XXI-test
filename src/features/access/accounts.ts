import type { Account, Role } from '../../domain/access.ts'
export type { Account, Role } from '../../domain/access.ts'
import { EngineError } from '../../engine/errors.ts'

const roster: readonly Account[] = [
  { id: 'admin_mhc', name: 'Анна', role: 'admin', clinic: 'МХЦ', department: null },
  { id: 'admin_child', name: 'Ирина', role: 'admin', clinic: 'Детская', department: null },
  { id: 'admin_rehab', name: 'Олег', role: 'admin', clinic: 'Реабилитация', department: null },
  { id: 'admin_dental', name: 'Нина', role: 'admin', clinic: 'Стоматология', department: null },
  { id: 'admin_diag', name: 'Лев', role: 'admin', clinic: 'Диагностика', department: null },
  { id: 'dispatcher', name: 'Елена', role: 'dispatcher', clinic: null, department: null },
  { id: 'it', name: 'Павел', role: 'service', clinic: null, department: 'ИТ' },
  { id: 'facilities', name: 'Илья', role: 'service', clinic: null, department: 'Эксплуатация' },
]

export function accounts() {
  return roster.map((account) => ({ ...account }))
}

export function requireActor(actorId: string): Account {
  const account = roster.find((person) => person.id === actorId)
  if (!account) throw new EngineError(401, 'Требуется вход в демо-кабинет.')
  return account
}

export function needRole(actorId: string, role: Role): Account {
  const account = requireActor(actorId)
  if (account.role !== role) throw new EngineError(403, 'В этом кабинете действие недоступно.')
  return account
}
