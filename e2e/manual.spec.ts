import { expect, test } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { getDb } from '../src/engine/db'
import { claim, execute } from '../src/engine/jobs'
import { clarify, createTicket, decide, ticketDetail } from '../src/engine/api'
import { settings, setSettings } from '../src/engine/telemetry'
import { getChat, newChat, say } from '../src/chat'
import { pauseAgent, takeOverChat, takeOverTicket } from '../src/manual'

const actor = 'admin_mhc'
const dispatcher = 'dispatcher'
const exec = promisify(execFile)
let previousDb: string | undefined
let previousMode: string | undefined
let temp: string

test.beforeEach(() => {
  previousDb = process.env.DB_PATH
  previousMode = process.env.AGENT_MODE
  temp = mkdtempSync(join(tmpdir(), 'clinic-manual-'))
  process.env.DB_PATH = join(temp, 'tickets.db')
  process.env.AGENT_MODE = 'fixture'
})
test.afterEach(() => {
  getDb().close()
  if (previousDb === undefined) delete process.env.DB_PATH
  else process.env.DB_PATH = previousDb
  if (previousMode === undefined) delete process.env.AGENT_MODE
  else process.env.AGENT_MODE = previousMode
  rmSync(temp, { recursive: true, force: true })
})

test('Перехват активного разбора исключает позднее автоназначение и сохраняет ручную проверку после уточнения', async () => {
  const t = createTicket(actor, 'event', 'МХЦ', 'Принтер в регистратуре не работает')
  const leased = claim()!
  const underway = execute(leased)
  const manual = takeOverTicket(dispatcher, t.id)
  expect(manual).toMatchObject({
    number: t.number,
    manual: true,
    phase: 'manual_review',
    status: 'review',
  })
  await underway
  expect(ticketDetail(actor, t.id).history.map((e) => e.status)).not.toContain(
    'recommendation_ready',
  )
  expect(
    takeOverTicket(actor, t.id).history.filter((e) => e.status === 'manual_review'),
  ).toHaveLength(1)
  expect(() => takeOverTicket('it', t.id)).toThrow()
  decide(dispatcher, t.id, 'Уточнение', 'Какой кабинет?')
  const clarified = clarify(actor, t.id, 'Кабинет 9')
  expect(clarified).toMatchObject({ phase: 'manual_review', manual: true, status: 'review' })
  expect(claim()).toBeNull()
  decide(dispatcher, t.id, 'ИТ')
  expect(claim()?.status).toBe('queued')
  expect(takeOverTicket(actor, t.id).status).toBe('queued')
})

test('При неизвестном результате HTTP запрещено сменить маршрут', () => {
  const t = createTicket(actor, 'event', 'МХЦ', 'Принтер')
  getDb().prepare("UPDATE tickets SET status='queued',route='ИТ',attempts=1 WHERE id=?").run(t.id)
  expect(takeOverTicket(dispatcher, t.id)).toMatchObject({dispatcherClaimed:true,status:'queued',route:'ИТ'})
  expect(ticketDetail(dispatcher, t.id).route).toBe('ИТ')
})

test('Автор забирает открытый диалог у выключенного агента; текст, история и зарезервированный номер сохранены', async () => {
  pauseAgent(dispatcher, 15)
  const chat = newChat(actor)
  expect(() => takeOverChat(actor, chat.id)).toThrow()
  const msg = 'В регистратуре не работает монитор'
  await say(actor, chat.id, msg, 'm1')
  expect(() => takeOverChat('admin_child', chat.id)).toThrow()
  expect(() => takeOverChat('it', chat.id)).toThrow()
  const ticket = takeOverChat(actor, chat.id)
  expect(ticket).toMatchObject({ id: chat.number, phase: 'manual_review', text: msg, manual: true })
  expect(ticket.chatMessages.some((m) => m.text === msg)).toBe(true)
  expect(takeOverChat(actor, chat.id).id).toBe(ticket.id)
  expect(getChat(actor, chat.id)).toMatchObject({ closed: true, pending: null })
  expect(claim()).toBeNull()
})

test('Пауза переживает новый процесс, worker автоматически продолжает заявку и ответ чата', async () => {
  const chat = newChat(actor)
  const t = createTicket(actor, 'timer', 'МХЦ', 'Принтер не работает')
  expect(() => pauseAgent(actor, 10)).toThrow()
  expect(() => pauseAgent(dispatcher, -1)).toThrow()
  const paused = pauseAgent(dispatcher, 2)
  expect(paused.agentEnabled).toBe(false)
  const text = 'Монитор погас в регистратуре'
  await say(actor, chat.id, text, 'input')
  expect(claim()).toBeNull()
  const check = await exec(process.execPath, [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    "import {settings} from './src/engine/telemetry.ts'; process.stdout.write(String(settings().agentPausedUntil))",
  ])
  expect(Number(check.stdout.trim())).toBe(paused.agentPausedUntil)
  const worker = spawn(process.execPath, ['--import', 'tsx', 'scripts/worker.ts'], {
    env: { ...process.env, AGENT_MODE: 'fixture', MODEL_DELAY_MS: '5' },
    stdio: 'ignore',
  })
  const shutdown = once(worker, 'exit')
  try {
    await expect.poll(() => getChat(actor, chat.id).draft, { timeout: 10000 }).toContain('Монитор')
    await expect
      .poll(() => ticketDetail(actor, t.id).history.map((e) => e.status))
      .toContain('recommendation_ready')
    expect(getChat(actor, chat.id).messages.filter((m) => m.text === text)).toHaveLength(1)
    expect(settings()).toMatchObject({ agentEnabled: true, agentPausedUntil: null })
  } finally {
    worker.kill('SIGTERM')
    await shutdown
  }
})

test('Пауза останавливает уже взятый разбор, сохраняет номер попытки и пропускает доставку', async () => {
  const running = createTicket(actor, 'active', 'МХЦ', 'Принтер не работает')
  const leased = claim()!
  const original = execute(leased)
  const deadline = pauseAgent(dispatcher, 60).agentPausedUntil!
  const delivery = createTicket(actor, 'approved', 'МХЦ', 'Сломался монитор')
  expect(delivery.lastError).toContain('Агент выключен')
  expect(delivery.nextAttemptAt).toBe(new Date(deadline).toISOString())
  getDb()
    .prepare("UPDATE tickets SET status='queued',route='ИТ',dueAt=0 WHERE id=?")
    .run(delivery.id)
  expect(claim()?.id).toBe(delivery.id)
  await original
  const paused = ticketDetail(dispatcher, running.id)
  expect(paused.phase).toBe('analysis_retry')
  expect(paused.nextAttemptAt).toBe(new Date(deadline).toISOString())
  expect(paused.history.at(-1)?.attempt).toBe(leased.analysisNumber)
  expect(paused.history.map((e) => e.status)).not.toContain('recommendation_ready')
  setSettings({ agentEnabled: true })
  expect(claim()?.id).toBe(running.id)
})
