import { createContext, useContext } from 'react'
import type { Account } from '../domain/access'

// Identity labels come from the same directory as the signed-in workspace. The
// composer never submits this label or a sender ID on the employee's behalf.
export const Participants = createContext<readonly Pick<Account, 'id' | 'name'>[]>([])

export function useParticipantName(id?: string | null) {
  return useContext(Participants).find((account) => account.id === id)?.name
}
