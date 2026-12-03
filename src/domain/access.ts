import type { Service } from './ticket.ts'
import type { Clinic } from './clinics.ts'

type Membership =
  | { role: 'admin'; clinic: Clinic; department: null }
  | { role: 'dispatcher'; clinic: null; department: null }
  | { role: 'service'; clinic: null; department: Service }
export type Role = Membership['role']
export type Account = Readonly<{ id: string; name: string } & Membership>
