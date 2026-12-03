import { z } from 'zod'
import { services } from './ticket.ts'

export const queueModes = ['up', 'down', 'drop_ack'] as const
export const queueModeSchema = z.enum(queueModes)
export type QueueMode = z.infer<typeof queueModeSchema>

function storedText(max: number) {
  // A retry compares the exact original payload in SQLite, including whitespace.
  return z
    .string()
    .max(max)
    .refine((value) => value.trim().length > 0 && !/[\u0000\p{Surrogate}]/u.test(value))
}

export const taskSchema = z.object({
  ticket_id: storedText(200),
  clinic: storedText(200),
  text: storedText(8000),
  route: z.enum(services),
})
export type DeliveryTask = z.infer<typeof taskSchema>

export const queueReceiptSchema = taskSchema.pick({ ticket_id: true })
export const queueModeReplySchema = z.object({ mode: queueModeSchema })
export const queueSnapshotSchema = queueModeReplySchema.extend({
  tasks: z.array(taskSchema.extend({ created_at: z.iso.datetime() })),
})
