import { z } from 'zod'
import { clinics } from './clinics.ts'
import { routes } from './ticket.ts'

// Check the wire length before trimming. Keep line breaks in descriptions but reject values
// that cannot round-trip in SQLite/UTF-8; otherwise replay could compare a different event.
export const storableText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => !/[\u0000\p{Surrogate}]/u.test(v))
// Opaque replay keys: reject blanks without rewriting the key.
export const identifier = storableText(256).refine((value) => value.trim().length > 0)
const trimmed = (max: number) => storableText(max).transform((s) => s.trim())
const nonBlank = (max: number) => trimmed(max).pipe(z.string().min(1))
export const eventInput = z.strictObject({
  eventId: nonBlank(200),
  clinic: z.string().pipe(z.enum(clinics)),
  text: nonBlank(4000),
})
export const decisionInput = z
  .strictObject({
    route: z.enum(routes),
    note: trimmed(2000).optional(),
    expectedVersion: z.int().nonnegative(),
  })
  .refine((value) => value.route !== 'Уточнение' || !!value.note, {
    path: ['note'],
    message: 'Нужен вопрос автору.',
  })
export const answerInput = z.strictObject({
  text: nonBlank(2000),
  expectedVersion: z.int().nonnegative(),
})
export type RequestEvent = z.input<typeof eventInput>
