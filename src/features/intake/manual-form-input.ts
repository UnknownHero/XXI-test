import { z } from 'zod'
import { identifier } from '../../domain/request-contract.ts'
import { services } from '../../domain/ticket.ts'
import { EngineError } from '../../engine/errors'

const answer = z.union([z.string().max(2000), z.number(), z.array(z.string().max(100)).max(40)])
export const manualFormInput = z
  .strictObject({
    requestId: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/),
    revision: z.string().min(1).max(250),
    templateId: z
      .union([z.string().max(81), z.string().startsWith('proposal:').max(109)])
      .nullable(),
    templateVersion: z.int().positive().nullable(),
    answers: z
      .record(z.string().min(1).max(100), answer)
      .refine((map) => Object.keys(map).length <= 12),
    text: z.string().max(4000),
    previousMessageId: identifier.optional(),
    requestedService: z.enum(services).nullish(),
  })
  .refine(
    (value) =>
      value.templateId !== null ||
      (value.templateVersion === null && Object.keys(value.answers).length === 0),
  )

export function parseManualForm(value: unknown) {
  const result = manualFormInput.safeParse(value)
  if (!result.success) throw new EngineError(400, 'Проверьте поля формы.')
  const input = result.data
  return {
    ...input,
    text: input.text.trim(),
    answers: Object.fromEntries(
      Object.entries(input.answers)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v] as const),
    ),
  }
}
