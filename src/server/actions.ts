import { createServerFn } from '@tanstack/react-start'
import type { input } from 'zod'
import type { operations, Operation } from './handler.server'

type Fields<K extends Operation> = input<(typeof operations)[K]['schema']>
export type CommandResult<K extends Operation> = Awaited<
  ReturnType<(typeof operations)[K]['invoke']>
>

// The registry lives on the server. Its types give each browser call exactly
// the payload it accepts and the result its implementation actually returns.
const execute = createServerFn({ method: 'POST' })
  .validator((payload: unknown) => payload)
  .handler(async ({ data }) => {
    const { handle } = await import('./handler.server')
    const { employeeMessage } = await import('./command-input')
    try {
      return { ok: true as const, value: await handle(data) }
    } catch (error) {
      return { ok: false as const, error: employeeMessage(error) }
    }
  })

type NoFieldOperation = {
  [K in Operation]: Fields<K> extends Record<string, never> ? K : never
}[Operation]
export function api<K extends NoFieldOperation>(op: K): Promise<CommandResult<K>>
export function api<K extends Operation>(
  op: K,
  fields: Fields<NoInfer<K>>,
): Promise<CommandResult<K>>
export async function api(op: Operation, fields?: object) {
  const result = await execute({ data: { ...fields, op } })
  if (!result.ok) throw new Error(result.error)
  return result.value
}
