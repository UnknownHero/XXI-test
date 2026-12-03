import { z } from 'zod'
import type { Account } from '../features/access/accounts'
import { EngineError } from '../engine/errors'
import { storableText } from '../domain/request-contract.ts'

type CurrentAccount = () => Account | null

export const noFields = z.strictObject({})
// IDs from an older client are opaque: reject empty input, but do not rewrite a replay key.
export const identifier = storableText(256).refine((value) => value.trim().length > 0)
export const byId = z.strictObject({ id: identifier })
export const ticketOrChat = z.union([byId, z.strictObject({ chatId: identifier })])

/** Each operation owns both its runtime input schema and its result type. */
export function publicCommand<S extends z.ZodType, R>(
  schema: S,
  run: (input: z.output<S>, current: CurrentAccount) => R,
) {
  return {
    schema,
    invoke(raw: unknown, current: CurrentAccount) {
      const result = schema.safeParse(raw)
      if (!result.success) {
        const path = result.error.issues[0]?.path.join('.')
        throw new EngineError(
          400,
          path ? 'Проверьте поле «' + path + '».' : 'Проверьте параметры операции.',
        )
      }
      return run(result.data, current)
    },
  }
}

export function employeeCommand<S extends z.ZodType, R>(
  schema: S,
  run: (actor: Account, input: z.output<S>) => R,
) {
  return publicCommand(schema, (input, current) => {
    const actor = current()
    if (!actor) throw new EngineError(401, 'Выберите сотрудника для входа')
    return run(actor, input)
  })
}

export function dispatcherCommand<S extends z.ZodType, R>(
  schema: S,
  run: (actor: Account, input: z.output<S>) => R,
) {
  return employeeCommand(schema, (actor, input) => {
    if (actor.role !== 'dispatcher') throw new EngineError(403, 'Операция доступна диспетчеру.')
    return run(actor, input)
  })
}

/** Only actionable domain failures cross the browser boundary. */
export function employeeMessage(error: unknown): string {
  if (error instanceof EngineError && error.status >= 400 && error.status < 500)
    return error.message
  return 'Сервис временно недоступен. Повторите попытку.'
}
