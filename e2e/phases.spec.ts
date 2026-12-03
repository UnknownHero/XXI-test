import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  advance,
  clarify,
  createTicket,
  decide,
  listTickets,
  retryDelivery,
  ticketDetail,
} from '../src/engine/api'
import { setSettings } from '../src/engine/telemetry'
import { getDb } from '../src/engine/db'
import { claim, execute } from '../src/engine/jobs'

let dir: string
let previous: string | undefined
test.beforeEach(() => {
  previous = process.env.DB_PATH
  dir = mkdtempSync(join(tmpdir(), 'clinic-stages-'))
  process.env.DB_PATH = join(dir, 'tickets.db')
})
test.afterEach(() => {
  getDb().close()
  if (previous === undefined) delete process.env.DB_PATH
  else process.env.DB_PATH = previous
  rmSync(dir, { recursive: true, force: true })
})

test('Уточнение, повторный разбор, повтор доставки и закрытие образуют непрерывную историю', async () => {
  setSettings({autoDispatch:false})
  const queueUrl = process.env.QUEUE_URL
  let available = false
  let posts = 0
  const queue = createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const chunk of req) parts.push(Buffer.from(chunk))
    posts++
    if (!available) {
      res.writeHead(503).end()
      return
    }
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'))
    res.end(JSON.stringify({ ticket_id: body.ticket_id }))
  })
  await new Promise<void>((resolve) => queue.listen(0, '127.0.0.1', resolve))
  process.env.QUEUE_URL = 'http://127.0.0.1:' + (queue.address() as AddressInfo).port
  try {
    expect(process.env.AGENT_MODE).toBe('fixture')
    const { id } = createTicket('admin_mhc', 'phases', 'МХЦ', 'В кабинете опять проблема')
    const read = () => ticketDetail('dispatcher', id)
    const expected: string[] = []
    function steps(...added: string[]) {
      expected.push(...added)
      const ticket = read()
      expect(ticket.history.map((h) => h.status)).toEqual(expected)
      expect(ticket.phase).toBe(expected.at(-1))
      expect(listTickets('admin_mhc')[0].phase).toBe(ticket.phase)
      expect(ticket.history.map((h) => h.at)).toEqual(ticket.history.map((h) => h.at).sort())
      return ticket
    }
    function start(phase: string) {
      const job = claim()!
      expect(job.id).toBe(id)
      steps(phase)
      return job
    }

    steps('registered', 'analysis_wait')
    expect(createTicket('admin_mhc', 'phases', 'МХЦ', 'В кабинете опять проблема').duplicate).toBe(
      true,
    )
    await execute(start('analysis_started'))
    expect(steps('recommendation_ready', 'dispatcher_question_wait')).toMatchObject({
      status: 'review',
      suggestion: 'Уточнение',
      currentQuestion: null,
    })
    expect(() => clarify('admin_mhc', id, 'Принтер')).toThrow()
    expect(() => decide('admin_mhc', id, 'Уточнение', 'Где?')).toThrow()
    expect(() => decide('dispatcher', id, 'Уточнение', ' ')).toThrow()
    const question = 'Какое оборудование вышло из строя?'
    decide('dispatcher', id, 'Уточнение', question)
    expect(steps('question_sent', 'author_wait')).toMatchObject({
      status: 'requested_info',
      currentQuestion: question,
    })
    expect(() => clarify('admin_child', id, 'Протекает кран')).toThrow()
    expect(listTickets('it')).toEqual([])
    clarify('admin_mhc', id, 'Не печатает принтер в кабинете 12')
    expect(steps('author_replied', 'reanalysis_wait')).toMatchObject({
      status: 'registered',
      currentQuestion: null,
      suggestion: null,
      route: null,
      reply: null,
    })
    await execute(start('analysis_started'))
    expect(steps('recommendation_ready', 'dispatcher_route_wait').suggestion).toBe('ИТ')
    decide('dispatcher', id, 'ИТ')
    steps('route_confirmed', 'delivery_wait')
    expect(retryDelivery('dispatcher')).toBe(0)
    await execute(start('delivery_started'))
    const retry = steps('delivery_retry')
    expect(retry.lastError).toContain('503')
    expect(retry.nextAttemptAt).toMatch(/^\d{4}-.*Z$/)
    expect(retry.history.at(-1)).toMatchObject({ attempt: 1, nextAttemptAt: retry.nextAttemptAt })
    expect(claim()).toBeNull()
    expect(() => retryDelivery('admin_mhc')).toThrow()
    available = true
    expect(retryDelivery('dispatcher')).toBe(1)
    expect(steps('delivery_retry_requested', 'delivery_wait').nextAttemptAt).toBeNull()
    await execute(start('delivery_started'))
    expect(steps('delivered', 'service_wait')).toMatchObject({
      status: 'delivered',
      nextAttemptAt: null,
      lastError: null,
    })
    expect(posts).toBe(2)
    expect(() => advance('facilities', id, 'delivered')).toThrow()
    advance('it', id, 'delivered')
    steps('in_progress')
    advance('it', id, 'delivered')
    advance('it', id, 'in_progress')
    advance('it', id, 'in_progress')
    expect(steps('done').status).toBe('done')
  } finally {
    if (queueUrl === undefined) delete process.env.QUEUE_URL
    else process.env.QUEUE_URL = queueUrl
    queue.closeAllConnections()
    await new Promise<void>((resolve) => queue.close(() => resolve()))
  }
})

test('После ошибки разбора видны причина, номер попытки и время следующего запуска', async () => {
  // У обработчика единственный адрес модели — тестовый HTTP сервер на loopback.
  let calls = 0
  const model = createServer((req, res) => {
    req.resume()
    if (req.url !== '/route') {
      res.writeHead(404).end()
      return
    }
    calls++
    if (calls === 1) {
      res.writeHead(503).end()
      return
    }
    res.end(
      JSON.stringify({
        provider: 'openai-codex',
        model: 'gpt-6-luna',
        thinking: 'medium',
        reply: 'Тестовая рекомендация', needsReview:true, responder:'dispatcher', reason:'Тестовый запрос ручной проверки.',
        route: 'ИТ',
      }),
    )
  })
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
  const { id } = createTicket('admin_child', 'analysis-retry', 'Детская', 'Не работает монитор')
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/worker.ts'], {
    env: {
      ...process.env,
      AGENT_MODE: 'pi',
      AGENT_KEY: 'test-key',
      PI_MODEL: 'gpt-6-luna',
      PI_THINKING: 'medium',
      AGENT_URL: 'http://127.0.0.1:' + (model.address() as AddressInfo).port,
    },
    stdio: 'ignore',
  })
  try {
    const read = () => ticketDetail('admin_child', id)
    await expect.poll(() => read().phase).toBe('analysis_retry')
    const backoff = read()
    expect(backoff.status).toBe('registered')
    expect(backoff.lastError).toContain('503')
    expect(Date.parse(backoff.nextAttemptAt!)).toBeGreaterThan(Date.parse(backoff.updatedAt))
    expect(backoff.history.at(-1)).toMatchObject({
      status: 'analysis_retry',
      attempt: 1,
      nextAttemptAt: backoff.nextAttemptAt,
    })
    await expect.poll(() => read().phase, { timeout: 15000 }).toBe('dispatcher_route_wait')
    const ready = read()
    expect(ready.history.map((h) => h.status)).toEqual([
      'registered',
      'analysis_wait',
      'analysis_started',
      'analysis_retry',
      'analysis_started',
      'recommendation_ready',
      'dispatcher_route_wait',
    ])
    expect(
      ready.history.filter((h) => h.status === 'analysis_started').map((h) => h.attempt),
    ).toEqual([1, 2])
    expect(ready.nextAttemptAt).toBeNull()
    expect(ready.lastError).toBeNull()
    expect(calls).toBe(2)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const finished = once(child, 'exit')
      child.kill('SIGTERM')
      await finished
    }
    model.closeAllConnections()
    await new Promise<void>((resolve) => model.close(() => resolve()))
  }
})

test('Открытие БД прежней версии сохраняет реальные даты и вопросы без вымышленных этапов', () => {
  // Формат до появления phase, currentQuestion и метаданных попыток в истории.
  const legacy = new DatabaseSync(process.env.DB_PATH!)
  legacy.exec(`CREATE TABLE tickets(
    id TEXT PRIMARY KEY, eventId TEXT NOT NULL, clinic TEXT NOT NULL, author TEXT NOT NULL,
    originalText TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,suggestion TEXT,reply TEXT,
    route TEXT,attempts INTEGER NOT NULL DEFAULT 0,lastError TEXT,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL,
    dueAt INTEGER NOT NULL DEFAULT 0,leaseUntil INTEGER NOT NULL DEFAULT 0,leaseToken TEXT,UNIQUE(clinic,eventId));
    CREATE TABLE ticket_history(sequence INTEGER PRIMARY KEY, ticketId TEXT NOT NULL, at TEXT NOT NULL,status TEXT NOT NULL,note TEXT NOT NULL);`)
  const start = '2026-11-18T08:00:00.000Z'
  const finish = '2026-11-18T08:05:00.000Z'
  const old =
    legacy.prepare(`INSERT INTO tickets(id,eventId,clinic,author,originalText,text,status,suggestion,route,createdAt,updatedAt)
    VALUES(?,?,'МХЦ','admin_mhc','Старое обращение','Старое обращение',?,?,?,?,?)`)
  old.run('old-question', 'Q', 'requested_info', 'Уточнение', null, start, finish)
  old.run('old-delivered', 'D', 'delivered', 'ИТ', 'ИТ', start, finish)
  old.run('old-review', 'R', 'review', 'Уточнение', null, start, finish)
  const question = 'В каком кабинете стоит принтер?'
  const log = legacy.prepare('INSERT INTO ticket_history(ticketId,at,status,note) VALUES(?,?,?,?)')
  log.run('old-question', start, 'registered', 'Анна зарегистрировал(а) обращение.')
  log.run('old-question', finish, 'requested_info', 'Елена запросил(а) уточнение. ' + question)
  log.run('old-delivered', finish, 'delivered', 'Очередь подтвердила приём. Попытка №1.')
  legacy.close()

  const ticket = ticketDetail('admin_mhc', 'old-question')
  expect(ticket).toMatchObject({
    status: 'requested_info',
    phase: 'author_wait',
    currentQuestion: question,
  })
  expect(ticket.history.map((h) => [h.status, h.at])).toEqual([
    ['registered', start],
    ['question_sent', finish],
  ])
  expect(ticket.history[1].note).toContain(question)
  expect(ticketDetail('admin_mhc', 'old-review')).toMatchObject({
    phase: 'dispatcher_question_wait',
    currentQuestion: null,
  })
  const delivered = ticketDetail('it', 'old-delivered')
  expect(delivered.phase).toBe('service_wait')
  expect(delivered.history.map((h) => h.status)).toEqual(['delivered'])
  expect(() => ticketDetail('admin_child', 'old-question')).toThrow()
  const answered = clarify('admin_mhc', 'old-question', 'Кабинет 12')
  expect(answered.phase).toBe('reanalysis_wait')
  expect(answered.currentQuestion).toBeNull()
  expect(answered.history.map((h) => h.status)).toEqual([
    'registered',
    'question_sent',
    'author_replied',
    'reanalysis_wait',
  ])
})
