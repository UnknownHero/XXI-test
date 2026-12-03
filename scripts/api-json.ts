import { z } from 'zod'
import { answerInput, decisionInput } from '../src/domain/request-contract.ts'
import { stdinJson } from './lib/json.ts'

// Closed CLI vocabulary: no expression evaluation. A missing field is an error, not the text "null".
const key = z.object({ apiKey: z.string().regex(/^xxi_[A-Za-z0-9_-]{43}$/) })
const keyId = z.object({ id: z.uuid() })
const receiptNumber = z.object({
  receipt: z.object({ number: z.string().regex(/^E[0-9]{2,19}$/) }),
})
const receiptVersion = z.object({ receipt: z.object({ decisionVersion: z.int().nonnegative() }) })
const decimalVersion = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .transform(Number)
  .pipe(z.int().nonnegative())

export async function apiJson(args: string[], read: () => Promise<unknown>): Promise<string> {
  const [cmd, ...rest] = args
  if (cmd === 'decision' && rest.length === 3) {
    const [version, route, note] = rest
    return JSON.stringify(
      decisionInput.parse({ expectedVersion: decimalVersion.parse(version), route, note }),
    )
  }
  if (cmd === 'clarification' && rest.length === 2) {
    const [version, text] = rest
    return JSON.stringify(
      answerInput.parse({ expectedVersion: decimalVersion.parse(version), text }),
    )
  }
  if (!rest.length)
    switch (cmd) {
      case 'key':
        return key.parse(await read()).apiKey
      case 'key-id':
        return keyId.parse(await read()).id
      case 'number':
        return receiptNumber.parse(await read()).receipt.number
      case 'version':
        return String(receiptVersion.parse(await read()).receipt.decisionVersion)
      case 'show':
        return JSON.stringify(await read(), null, 2)
    }
  throw Error(
    'Команды: key | key-id | number | version | show | decision VERSION ROUTE NOTE | clarification VERSION TEXT',
  )
}
if (import.meta.main) {
  try {
    console.log(await apiJson(process.argv.slice(2), () => stdinJson(256 * 1024)))
  } catch (error) {
    // Never echo the body on validation failure: it may be an issued credential.
    console.error(
      error instanceof z.ZodError
        ? 'Неверные поля JSON или аргументы команды.'
        : error instanceof Error
          ? error.message
          : 'Ошибка ввода.',
    )
    process.exitCode = 1
  }
}
