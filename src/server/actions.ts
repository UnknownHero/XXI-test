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
      const value = await handle(data)
      return { ok: true as const, value, serverTime: Date.now() }
    } catch (error) {
      return { ok: false as const, error: employeeMessage(error) }
    }
  })

// Saved messages use the server's clock, not the employee's device settings.
// Advance the most recent estimate with elapsed time, even between polls.
let serverOffset: number | undefined
export function serverNow() {
  return serverOffset === undefined ? Date.now() : serverOffset + performance.now()
}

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
  if (typeof window !== 'undefined') {
    // A delayed or out-of-order response must not move a running countdown backwards.
    serverOffset = Math.max(serverOffset ?? -Infinity, result.serverTime - performance.now())
  }
  return result.value
}
