import { z } from 'zod'
import { routes } from './ticket.ts'

// Body schemas shared by the public API and the browser command adapter. Neither accepts an actor.
export const eventInput = z.strictObject({
  eventId: z.string().min(1).max(200),
  clinic: z.string(),
  text: z.string().min(1).max(4000),
})
export const decisionInput = z.strictObject({
  route: z.enum(routes),
  note: z.string().max(2000).optional(),
  expectedVersion: z.int().nonnegative(),
})
export const answerInput = z.strictObject({
  text: z.string().min(1).max(2000),
  expectedVersion: z.int().nonnegative(),
})
export type RequestEvent = z.infer<typeof eventInput>
