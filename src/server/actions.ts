import { createServerFn } from '@tanstack/react-start'

export type RequestCommand = { op: string; [key: string]: unknown }

// Return domain errors as ordinary values so the production server preserves
// the message that the employee can act on.
const execute = createServerFn({ method: 'POST' })
  .validator((payload: RequestCommand) => {
    if (!payload || typeof payload.op !== 'string') throw new Error('Не указана операция')
    return payload
  })
  .handler(async ({ data }) => {
    const { handle } = await import('./handler.server')
    try {
      return { ok: true as const, value: await handle(data) }
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : 'Операцию не удалось выполнить',
      }
    }
  })

export async function command(input: { data: RequestCommand }) {
  const result = await execute(input)
  if (!result.ok) throw new Error(result.error)
  return result.value
}
