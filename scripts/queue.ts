import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { openDatabase } from '../src/engine/db.ts'

const db = openDatabase(process.env.QUEUE_DB_PATH || './data/queue.sqlite')
db.exec(`
  CREATE TABLE IF NOT EXISTS queue_state (id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL);
  INSERT OR IGNORE INTO queue_state(id,mode) VALUES(1,'up');
  CREATE TABLE IF NOT EXISTS queue_tasks(
    ticket_id TEXT PRIMARY KEY, clinic TEXT NOT NULL, text TEXT NOT NULL, route TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`)
const key = Buffer.from(process.env.QUEUE_KEY || 'demo-queue-key')
const host = process.env.QUEUE_HOST || '127.0.0.1'
const port = Number(process.env.QUEUE_PORT || 8765)
const mode = () => String(db.prepare('SELECT mode FROM queue_state WHERE id=1').get()!.mode)
function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(body))
}
async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let total = 0
  const parts: Buffer[] = []
  for await (const part of req) {
    total += part.length
    if (total > 65536) throw new Error('Слишком большое сообщение.')
    parts.push(Buffer.from(part))
  }
  const value = JSON.parse(Buffer.concat(parts).toString('utf8'))
  if (!value || Array.isArray(value) || typeof value !== 'object')
    throw new Error('Требуется JSON-объект.')
  return value
}
const server = createServer(async (req, res) => {
  const path = req.url?.split('?')[0]
  if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true, mode: mode() })
  const provided = Buffer.from(String(req.headers['x-queue-key'] || ''))
  if (provided.length !== key.length || !timingSafeEqual(provided, key)) {
    return send(res, 401, { error: 'Требуется ключ очереди.' })
  }
  if (req.method === 'GET' && path === '/tasks') {
    return send(res, 200, {
      mode: mode(),
      tasks: db.prepare('SELECT * FROM queue_tasks ORDER BY rowid DESC').all(),
    })
  }
  if (req.method !== 'POST' || (path !== '/mode' && path !== '/tasks'))
    return send(res, 404, { error: 'Маршрут не найден.' })
  let body: Record<string, unknown>
  try {
    body = await readJson(req)
  } catch {
    return send(res, 400, { error: 'Требуется JSON-объект размером до 64 КиБ.' })
  }
  try {
    if (path === '/mode') {
      if (typeof body.mode !== 'string' || !['up', 'down', 'drop_ack'].includes(body.mode))
        return send(res, 400, { error: 'Неизвестный режим.' })
      db.prepare('UPDATE queue_state SET mode=? WHERE id=1').run(String(body.mode))
      return send(res, 200, { mode: mode() })
    }
    const current = mode()
    if (current === 'down') return send(res, 503, { error: 'Приём заявок временно отключён.' })
    const { ticket_id, clinic, text, route } = body
    if (
      typeof ticket_id !== 'string' ||
      !ticket_id.trim() ||
      ticket_id.length > 200 ||
      typeof clinic !== 'string' ||
      !clinic.trim() ||
      clinic.length > 200 ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 8000 ||
      (route !== 'ИТ' && route !== 'Эксплуатация')
    )
      return send(res, 400, { error: 'Некорректная заявка.' })
    // Уникальный ключ защищает и повтор после потери HTTP-ответа.
    const inserted = db
      .prepare(
        `INSERT INTO queue_tasks(ticket_id,clinic,text,route,created_at)
      VALUES (?,?,?,?,?) ON CONFLICT(ticket_id) DO NOTHING`,
      )
      .run(ticket_id, clinic, text, route, new Date().toISOString()).changes
    if (!inserted) {
      const row = db
        .prepare('SELECT clinic,text,route FROM queue_tasks WHERE ticket_id=?')
        .get(ticket_id)!
      if (row.clinic !== clinic || row.text !== text || row.route !== route) {
        return send(res, 409, { error: 'Этот номер уже занят заявкой с другим содержимым.' })
      }
      return send(res, 200, { ticket_id })
    }
    if (current === 'drop_ack') {
      req.socket.destroy()
      return
    }
    send(res, 201, { ticket_id })
  } catch {
    send(res, 500, { error: 'Ошибка хранилища очереди.' })
  }
})
server.listen(port, host, () => console.log('Очередь слушает ' + host + ':' + port))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => db.close()))
