import type { z } from 'zod'
import { EngineError } from '../../engine/errors.ts'

export function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } })
}

/** Bound the stream, not just Content-Length. Do not send parser errors or input back to the caller. */
export async function readBody<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<z.output<S>> {
  if (
    request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !==
    'application/json'
  )
    throw new EngineError(415, 'Ожидается application/json.')
  const limit = 32 * 1024
  const tooLarge = () => new EngineError(413, 'Превышен размер тела запроса.')
  if (Number(request.headers.get('content-length')) > limit) throw tooLarge()
  const reader = request.body?.getReader()
  if (!reader) throw new EngineError(400, 'Требуется JSON-объект.')
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > limit) {
        void reader.cancel().catch(() => undefined)
        throw tooLarge()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw new EngineError(400, 'Передайте корректный JSON в UTF-8.')
  }
  const input = schema.safeParse(payload)
  if (!input.success)
    throw new EngineError(
      400,
      'Проверьте поля запроса: ' + (input.error.issues[0]?.path.join('.') || 'недопустимый формат'),
    )
  return input.data
}
