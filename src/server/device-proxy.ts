import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Readable } from 'node:stream'
import { defineHandler } from 'nitro'

const root = '/openai-device'
const flowCookie = 'pi_device_flow='
const maxBody = 2048

function errorResponse(status: number, message: string, extra?: Record<string, string>) {
  return Response.json(
    { error: message },
    { status, headers: { 'cache-control': 'no-store', ...extra } },
  )
}

async function smallBody(request: Request) {
  const size = request.headers.get('content-length')
  if (size !== null && (!/^\d+$/.test(size) || Number(size) > maxBody)) return null
  const reader = request.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const chunks: Buffer[] = []
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, length)
      length += value.byteLength
      if (length > maxBody) return null
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
}

export default defineHandler(async (event) => {
  const request = event.req
  const path = event.url.pathname
  const page = path === root || path === root + '/'
  const asset = /^\/openai-device\/assets\/[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(path)
  const status = path === root + '/api/status'
  const action = path === root + '/api/device'
  if (!page && !asset && !status && !action) return errorResponse(404, 'Страница не найдена.')
  const allowed = action ? ['POST'] : status ? ['GET'] : ['GET', 'HEAD']
  if (!allowed.includes(request.method))
    return errorResponse(405, 'Метод недоступен.', { allow: allowed.join(', ') })

  // Keep the browser-visible authority. The upstream checks it against Origin.
  // Only the configured internal address controls the connection destination.
  const host = request.headers.get('host')
  if (!host || !/^(?:[\da-z.-]+|\[[\da-f:]+\])(?::\d{1,5})?$/i.test(host)) {
    return errorResponse(400, 'Не удалось определить адрес приложения.')
  }
  const headers: Record<string, string> = { host }
  for (const name of ['origin', 'sec-fetch-site', 'content-type']) {
    const value = request.headers.get(name)
    if (value !== null) headers[name] = value
  }
  const cookies = (request.headers.get('cookie') || '')
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(flowCookie))
  if (cookies.length === 1) headers.cookie = cookies[0]

  try {
    const body = action ? await smallBody(request) : undefined
    if (body === null) return errorResponse(413, 'Слишком большой запрос.')
    if (body) headers['content-length'] = String(body.length)
    const upstream = new URL(process.env.PI_ADMIN_URL || 'http://agent:8788')
    if (
      !['http:', 'https:'].includes(upstream.protocol) ||
      upstream.username ||
      upstream.password
    ) {
      return errorResponse(503, 'Сервис подключения недоступен.')
    }
    const send = upstream.protocol === 'https:' ? httpsRequest : httpRequest
    return await new Promise<Response>((resolve, reject) => {
      const outgoing = send(
        upstream,
        {
          method: request.method,
          path: path + event.url.search,
          headers,
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]),
          ...(upstream.protocol === 'https:' ? { servername: upstream.hostname } : {}),
        },
        (incoming) => {
          const responseHeaders = new Headers()
          for (const name of [
            'content-type',
            'content-length',
            'cache-control',
            'referrer-policy',
            'x-content-type-options',
            'x-frame-options',
            'content-security-policy',
            'cross-origin-resource-policy',
            'cross-origin-opener-policy',
            'retry-after',
            'allow',
            'www-authenticate',
          ]) {
            const value = incoming.headers[name]
            if (typeof value === 'string') responseHeaders.set(name, value)
          }
          for (const cookie of incoming.headers['set-cookie'] || []) {
            if (cookie.startsWith(flowCookie)) responseHeaders.append('set-cookie', cookie)
          }
          const code = incoming.statusCode || 502
          if (request.method === 'HEAD' || [204, 205, 304].includes(code)) {
            incoming.resume()
            resolve(new Response(null, { status: code, headers: responseHeaders }))
            return
          }
          const stream = Readable.toWeb(incoming) as ReadableStream<Uint8Array>
          resolve(new Response(stream, { status: code, headers: responseHeaders }))
        },
      )
      outgoing.on('error', reject)
      outgoing.end(body)
    })
  } catch {
    return errorResponse(503, 'Сервис подключения временно недоступен.')
  }
})
