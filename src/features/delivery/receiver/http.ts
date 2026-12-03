import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { queueModeReplySchema, taskSchema } from '../../../domain/delivery.ts'
import type { openQueueStore } from '../../../infrastructure/sqlite/receiver.ts'

const bodyLimit = 64 * 1024

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > bodyLimit) throw new RangeError()
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
}

export function createQueueServer(store: ReturnType<typeof openQueueStore>, secret: string) {
  const key = Buffer.from(secret)
  return createServer(async (req, res) => {
    const path = req.url?.split('?')[0]
    try {
      if (req.method === 'GET' && path === '/health')
        return send(res, 200, { ok: true, mode: store.mode() })
      const provided = Buffer.from(String(req.headers['x-queue-key'] ?? ''))
      if (provided.length !== key.length || !timingSafeEqual(provided, key))
        return send(res, 401, { error: 'Требуется ключ очереди.' })
      if (req.method === 'GET' && path === '/tasks')
        return send(res, 200, { mode: store.mode(), tasks: store.list() })
      if (req.method !== 'POST' || (path !== '/mode' && path !== '/tasks'))
        return send(res, 404, { error: 'Маршрут не найден.' })

      let body: unknown
      try {
        body = await readJson(req)
      } catch {
        return send(res, 400, { error: 'Требуется JSON-объект размером до 64 КиБ.' })
      }
      if (path === '/mode') {
        const requested = queueModeReplySchema.safeParse(body)
        if (!requested.success) return send(res, 400, { error: 'Неизвестный режим.' })
        store.setMode(requested.data.mode)
        return send(res, 200, requested.data)
      }

      const mode = store.mode()
      if (mode === 'down') return send(res, 503, { error: 'Приём заявок временно отключён.' })
      const task = taskSchema.safeParse(body)
      if (!task.success) return send(res, 400, { error: 'Некорректная заявка.' })
      const result = store.accept(task.data)
      if (result === 'conflict')
        return send(res, 409, { error: 'Этот номер уже занят заявкой с другим содержимым.' })
      if (result === 'created' && mode === 'drop_ack') {
        req.socket.destroy()
        return
      }
      send(res, result === 'created' ? 201 : 200, { ticket_id: task.data.ticket_id })
    } catch {
      send(res, 500, { error: 'Ошибка хранилища очереди.' })
    }
  })
}
