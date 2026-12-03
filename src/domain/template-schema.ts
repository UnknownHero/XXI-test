import { z } from 'zod'
import type { FieldSpec, ChatTemplate } from './knowledge.ts'

export const fieldSpecSchema = z.object({
  label: z.string(),
  type: z.enum(['text', 'textarea', 'number', 'date', 'select', 'multiselect']),
  options: z.array(z.string()).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  required: z.boolean().optional(),
  integer: z.boolean().optional(),
}) satisfies z.ZodType<FieldSpec>

const textAnswers = z.record(z.string(), z.string())

/** Older snapshots predate typed fields and per-field validation errors. */
export const chatTemplateSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  status: z.enum(['proposed', 'verified']),
  fields: z.array(z.string()),
  missingFields: z.array(z.string()),
  fieldSpecs: z.array(fieldSpecSchema).optional(),
  assignedQuestion: z.int().positive().optional(),
  version: z.int().positive().optional(),
  answers: textAnswers.optional(),
  errors: textAnswers.optional(),
}) satisfies z.ZodType<ChatTemplate>

export const storedTemplateSchema = z
  .string()
  .transform((value): unknown => JSON.parse(value))
  .pipe(chatTemplateSchema)
  .nullable()
