import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { claim, execute } from '../src/engine/jobs'
import { takeOverTicket } from '../src/manual.ts'
import { advance, createTicket, decide, report, reserveEventId, retryAfterReconciliation, retryDelivery, ticketDetail } from '../src/engine/api'
import { listInbox } from '../src/engine/inbox'
import { workspaceInbox } from '../src/server/inbox'
import { requireActor } from '../src/features/access/accounts'
import { getDb } from '../src/engine/db'
import { setSettings } from '../src/engine/telemetry'
import { newChat, getChat, say, confirmChat } from '../src/chat'

const exec = promisify(execFile)
const actor = 'admin_mhc'
let dir: string
let previous: string | undefined
let previousMode: string | undefined
test.beforeEach(() => {
  previous = process.env.DB_PATH
  previousMode = process.env.AGENT_MODE
  dir = mkdtempSync(join(tmpdir(), 'clinic-inbox-'))
  process.env.DB_PATH = join(dir, 'desk.sqlite')
  process.env.AGENT_MODE = 'fixture'
})
test.afterEach(() => {
  getDb().close()
  if (previous === undefined) delete process.env.DB_PATH
  else process.env.DB_PATH = previous
  if (previousMode === undefined) delete process.env.AGENT_MODE
  else process.env.AGENT_MODE = previousMode
  rmSync(dir, { recursive: true, force: true })
})

test('Поиск и статус охватывают все доступные страницы, а не только последние заявки', async () => {
  const admin = requireActor(actor)
  const expected = Array.from({length: 21}, (_, i) =>
    createTicket(actor, `old-${i}`, 'МХЦ', `ПрИнТеР 50%_${i}`).number).reverse()
  createTicket('admin_child', 'hidden', 'Детская', 'Принтер 50%_')
  const draft = newChat(actor)
  for (let i = 0; i < 105; i++) createTicket(actor, `new-${i}`, 'МХЦ', 'Принтер 5000')
  const first = await workspaceInbox(admin, {query: 'принтер 50%_'})
  expect(first.items.map(row => row.number)).toEqual(expected.slice(0, 20))
  expect(first.nextCursor).toBeTruthy()
  const rest = await workspaceInbox(admin, {query: 'принтер 50%_', cursor: first.nextCursor!})
  expect(rest.items.map(row => row.number)).toEqual(expected.slice(20))
  expect(rest.nextCursor).toBeNull()
  expect((await workspaceInbox(admin, {status: 'draft'})).items.map(row => row.number)).toEqual([draft.number])
  expect((await workspaceInbox(admin, {query: 'Принтер', status: 'draft'})).items).toEqual([])
})

test('Меню открывает диалог одним нажатием и не создаёт заявки при перезагрузке', async ({page}) => {
  await page.goto('/')
  await page.getByRole('button', {name: /Анна/}).click()
  const main = page.getByRole('main')
  const recent = page.getByRole('group', {name: 'Последние заявки'}).locator('[data-number]')
  await expect(main.getByRole('heading', {name: 'Все заявки'})).toBeVisible()
  await expect(main.getByRole('searchbox')).toBeVisible()
  let latest = ''
  for (let i = 0; i < 21; i++) {
    await page.getByRole('button', {name: 'Новая заявка', exact: true}).click()
    await expect(recent.first()).toHaveAttribute('aria-current', 'true')
    await expect(recent.first()).not.toHaveAttribute('data-number', latest)
    latest = (await recent.first().getAttribute('data-number'))!
  }
  await expect(recent).toHaveCount(5)
  await page.getByRole('button', {name: 'Показать все заявки'}).click()
  const search = main.getByRole('searchbox')
  const filter = main.getByRole('combobox')
  await filter.selectOption('draft')
  await search.fill('нет такой заявки')
  await expect(main.getByText('Заявки не найдены')).toBeVisible()
  await search.fill('E')
  await main.getByRole('button', {name: 'Следующая'}).click()
  const older = main.locator('[data-number]').first()
  await expect(older).toBeVisible()
  const olderNumber = await older.getAttribute('data-number')
  for (const name of ['Все заявки', 'Показать все заявки']) {
    await older.click()
    await expect(search).toHaveCount(0)
    await page.getByRole('button', {name, exact: true}).click()
    await expect(search).toHaveValue('E')
    await expect(filter).toHaveValue('draft')
    await expect(main.getByRole('button', {name: 'Предыдущая'})).toBeEnabled()
    await expect(older).toHaveAttribute('data-number', olderNumber!)
  }
  await search.fill('нет такой заявки')
  await expect(main.getByText('Заявки не найдены')).toBeVisible()
  await expect(recent).toHaveCount(5)
  await page.reload()
  await expect(main.getByRole('heading', {name: 'Все заявки'})).toBeVisible()
  await expect(recent.first()).toHaveAttribute('data-number', latest)
  await expect(main.locator(`[data-number="${latest}"]`)).not.toContainText('МХЦ')
  await page.setViewportSize({width: 390, height: 844})
  const menu = page.getByRole('button', {name: 'Открыть меню'})
  const close = page.getByRole('button', {name: 'Закрыть', exact: true})
  await expect(page.getByRole('navigation', {name: 'Разделы'})).toHaveCount(0)
  await menu.focus()
  await page.keyboard.press('Enter')
  await expect(close).toBeFocused()
  await page.locator('main input[type=search]').evaluate(input => (input as HTMLInputElement).focus())
  await expect(close).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', {name: 'Новая заявка', exact: true})).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  await menu.click()
  await recent.first().click()
  await expect(menu).toHaveAttribute('aria-expanded', 'false')
  await expect(menu).toBeFocused()
  await expect(main.getByRole('searchbox')).toHaveCount(0)
  await menu.click()
  await page.setViewportSize({width: 1360, height: 900})
  await page.getByRole('button', {name: 'Все заявки', exact: true}).click()
  await search.fill('первый сотрудник')
  await filter.selectOption('draft')
  await page.getByRole('button', {name: 'Сменить сотрудника'}).click()
  await page.getByRole('button', {name: /Ирина/}).click()
  await expect(search).toHaveValue('')
  await expect(filter).toHaveValue('')
})

test('Один номер от начала чата до закрытия, независимые ключи событий, стабильные страницы', async () => {
  const chat = newChat(actor)
  expect(chat.number).toBe('E01')
  // An external source is free to use the same event key as an internal chat receipt.
  const form = createTicket(actor, 'chat:' + chat.id, 'МХЦ', 'Сломался монитор')
  expect(form.number).toBe('E02')
  expect(form.id).toBe(form.number)
  const other = createTicket('admin_child', 'e', 'Детская', 'Кран')
  expect(other.number).toBe('E03')
  let turn = await say(actor, chat.id, 'Не включается принтер в регистратуре', 'm1')
  const originalTitle = turn.title
  turn = await say(actor, chat.id, 'Экран также не работает', 'm2')
  expect(turn.title).not.toBe(originalTitle)
  expect(turn.title.length).toBeLessThanOrEqual(72)
  const first = listInbox(actor, null, 1)
  expect(first.items.map((x) => x.number)).toEqual(['E02'])
  expect(listInbox('dispatcher').items.filter(x=>x.kind==='chat').map(x=>x.id)).toEqual([chat.id])
  expect(listInbox('admin_child').items.map((x) => x.number)).toEqual(['E03'])
  const done = confirmChat(actor, chat.id, turn.draftVersion!)
  expect(done.number).toBe('E01')
  expect(done.ticketId).toBe(chat.number)
  expect(confirmChat(actor, chat.id, turn.draftVersion!).ticketId).toBe(done.ticketId)
  const card = ticketDetail(actor, done.ticketId!)
  expect(card.title).toBe(turn.title)
  expect(card.number).toBe('E01')
  expect(card.chatMessages.at(-1)?.text).toContain('E01')
  expect(card.chatMessages.at(-1)?.text).not.toContain(chat.id)
  expect(createTicket(actor, 'chat:' + chat.id, 'МХЦ', 'Сломался монитор').id).toBe(form.id)
  expect(newChat(actor).number).toBe('E04')
  expect(listInbox(actor, first.nextCursor, 1)).toMatchObject({
    items: [{ kind: 'ticket', number: 'E01', id: card.id }],
    nextCursor: null,
  })
  expect(listInbox(actor).items.map((x) => x.number)).toEqual(['E04', 'E02', 'E01'])
  expect(listInbox('it').items).toHaveLength(0)
  getDb()
    .prepare("UPDATE tickets SET route='ИТ',status='queued',phase='delivery_wait' WHERE id=?")
    .run(card.id)
  expect(listInbox('it').items.map((x) => x.number)).toEqual(['E01'])
  expect(ticketDetail('it', card.id).status).toBe('queued')
  expect(listInbox('facilities').items).toHaveLength(0)
  expect(() => ticketDetail('facilities', card.id)).toThrow()
  expect(() => advance('it', card.id, 'delivered')).toThrow()
  getDb()
    .prepare("UPDATE tickets SET route='ИТ',status='done',phase='done' WHERE id=?")
    .run(card.id)
  expect(listInbox('it').items.map((x) => x.number)).toEqual(['E01'])
  expect(listInbox('facilities').items).toHaveLength(0)
})

test('Старая база получает стабильные номера, связанные чат и заявка сохраняют UUID и историю', async () => {
  const db = new DatabaseSync(process.env.DB_PATH!)
  db.exec(`CREATE TABLE tickets(id TEXT PRIMARY KEY,eventId TEXT,clinic TEXT,author TEXT,originalText TEXT,text TEXT,status TEXT,
    suggestion TEXT,reply TEXT,route TEXT,attempts INTEGER DEFAULT 0,lastError TEXT,createdAt TEXT,updatedAt TEXT,
    dueAt INTEGER DEFAULT 0,leaseUntil INTEGER DEFAULT 0,leaseToken TEXT,UNIQUE(clinic,eventId));
    CREATE TABLE chats(id TEXT PRIMARY KEY,owner TEXT NOT NULL,clinic TEXT NOT NULL,title TEXT NOT NULL,draft TEXT,ticket_id TEXT UNIQUE REFERENCES tickets(id));
    CREATE TABLE chat_messages(seq INTEGER PRIMARY KEY,chat_id TEXT NOT NULL REFERENCES chats(id),role TEXT NOT NULL,text TEXT NOT NULL,event_key TEXT,UNIQUE(chat_id,event_key));
    INSERT INTO tickets(id,eventId,clinic,author,originalText,text,status,createdAt,updatedAt) VALUES
      ('old-ticket','chat:old-chat','МХЦ','admin_mhc','Принтер','Принтер','registered','2026-01-01','2026-01-01');
    INSERT INTO chats VALUES ('old-chat','admin_mhc','МХЦ','Принтер',NULL,'old-ticket'),('draft','admin_mhc','МХЦ','Черновик',NULL,NULL);
    INSERT INTO chat_messages(chat_id,role,text) VALUES ('old-chat','assistant','Заявка old-ticket зарегистрирована. Её статус доступен в списке заявок.');`)
  db.close()
  expect(getChat(actor, 'old-chat').number).toBe('E01')
  expect(ticketDetail(actor, 'old-ticket').chatMessages[0].text).toContain('E01')
  expect(getDb().prepare('SELECT text FROM chat_messages WHERE seq=1').get()?.text).toContain(
    'old-ticket',
  )
  expect(listInbox(actor).items.map((x) => x.id)).toEqual(['draft', 'old-ticket'])
  expect(newChat(actor).number).toBe('E03')
  const reopened = await exec(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      "import {listInbox} from './src/engine/inbox.ts';console.log(listInbox('admin_mhc').items.map(x=>x.number).join(','))",
    ],
    { env: process.env },
  )
  expect(reopened.stdout.trim()).toBe('E03,E02,E01')
})

test('Четыре процесса одновременно регистрируют чаты и повтор одного события без пропуска номера', async () => {
  getDb()
  const run = `import {newChat} from './src/chat.ts';import {createTicket} from './src/engine/api.ts';
    createTicket('admin_mhc','same-key','МХЦ','Принтер');for(let i=0;i<5;i++)newChat('admin_mhc');`
  await Promise.all(
    Array.from({ length: 4 }, () =>
      exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', run], {
        env: process.env,
      }),
    ),
  )
  const page = listInbox(actor, null, 100)
  expect(page.items.map((x) => x.number)).toEqual(
    Array.from({ length: 21 }, (_, i) => 'E' + String(21 - i).padStart(2, '0')),
  )
  expect(page.items.filter((x) => x.kind === 'ticket')).toHaveLength(1)
})

test('Резерв номера события пропускает занятые ключи и не создаёт заявки', async () => {
  createTicket('admin_child', 'E04', 'Детская', 'Кран')
  createTicket(actor, 'E05', 'МХЦ', 'Принтер')
  expect(() => reserveEventId('dispatcher')).toThrow()

  const command = "import {reserveEventId} from './src/engine/api.ts'; console.log(reserveEventId(process.argv[1]))"
  const results = await Promise.all([actor, 'admin_child'].map(id =>
    exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', command, id]),
  ))
  const keys = [...results.map(result => result.stdout.trim()), reserveEventId(actor)]
  for (const key of keys) {
    expect(key).toMatch(/^E\d+$/)
    expect(Number(key.slice(1))).toBeGreaterThan(5)
  }
  expect(new Set(keys).size).toBe(3)
  expect(listInbox('dispatcher').items).toHaveLength(2)
})

test('Выключенный агент сохраняет реплику, после включения тот же запрос восстанавливает диалог', async () => {
  const chat = newChat(actor)
  setSettings({ agentEnabled: false })
  const text = 'Не включается принтер в регистратуре'
  const held = await say(actor, chat.id, text, 'retry-after-enable')
  expect(held.pending?.error).toContain('Агент выключен')
  expect(held.messages.filter((m) => m.role === 'user')).toHaveLength(1)
  expect(listInbox(actor).items[0].status).toBe('chat_error')
  setSettings({ agentEnabled: true })
  const resumed = await say(actor, chat.id, text, 'retry-after-enable')
  expect(resumed.number).toBe(held.number)
  expect(resumed.draft).toContain('принтер')
  expect(resumed.pending).toBeNull()
  expect(resumed.messages.filter((m) => m.role === 'user')).toHaveLength(1)
  expect(getDb().prepare('SELECT count(*) AS n FROM agent_calls').get()?.n).toBe(0)
})

test('CLI находит один публичный номер при совпадении с внешним ключом другой заявки', async () => {
  const first = createTicket(actor, 'original-event', 'МХЦ', 'Принтер')
  const second = createTicket('admin_child', first.number, 'Детская', 'Кран')
  const inspect = async (...args: string[]) =>
    (await exec(process.execPath, ['--import', 'tsx', 'scripts/inspect.ts', ...args])).stdout
  const byNumber = await inspect(first.number)
  expect(byNumber).toContain('МХЦ')
  expect(byNumber).not.toContain('Детская')
  expect(await inspect('original-event')).toBe(byNumber)
  expect(await inspect(first.id)).toBe(byNumber)
  expect(await inspect(second.id)).toContain('Детская')
  const list = await inspect()
  expect(list).toContain('externalEvent')
  expect(list).toContain(second.number)
  expect(list).not.toMatch(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i)
})

test('Очередь получает публичный ticket_id при первой доставке и повторе', async () => {
  const submitted = createTicket(actor, 'event', 'МХЦ', 'Принтер не работает')
  const ids: string[] = []
  const queue = createServer(async (req, res) => {
    let payload = ''
    for await (const chunk of req) payload += chunk
    const { ticket_id } = JSON.parse(payload)
    ids.push(ticket_id)
    res.writeHead(ids.length === 1 ? 503 : 201, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ticket_id }))
  })
  const previousUrl = process.env.QUEUE_URL
  queue.listen(0, '127.0.0.1')
  await once(queue, 'listening')
  try {
    process.env.QUEUE_URL = 'http://127.0.0.1:' + (queue.address() as AddressInfo).port
    const db = getDb()
    takeOverTicket('dispatcher', submitted.id)
    decide('dispatcher', submitted.id, 'ИТ')
    await execute(claim()!)
    expect(ticketDetail(actor, submitted.id).phase).toBe('delivery_retry')
    db.prepare('UPDATE tickets SET dueAt=0 WHERE id=?').run(submitted.id)
    await execute(claim()!)
    expect(ticketDetail(actor, submitted.id).status).toBe('delivered')
    expect(ids).toEqual([submitted.number, submitted.number])
  } finally {
    if (previousUrl === undefined) delete process.env.QUEUE_URL
    else process.env.QUEUE_URL = previousUrl
    await new Promise<void>((resolve) => queue.close(() => resolve()))
  }
})

test('Конфликт HTTP 409 останавливает доставку до индивидуальной сверки диспетчером', async () => {
  const submitted = createTicket(actor, 'conflict', 'МХЦ', 'Не печатает принтер')
  const queuePath = join(dir, 'destination.sqlite')
  const previousUrl = process.env.QUEUE_URL
  const queue = spawn(process.execPath, ['--import', 'tsx', 'scripts/queue.ts'], {
    env: { ...process.env, QUEUE_DB_PATH: queuePath, QUEUE_HOST: '127.0.0.1', QUEUE_PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let receiver: DatabaseSync | undefined
  try {
    let port: string | undefined
    for await (const line of createInterface({ input: queue.stdout })) {
      port = /127\.0\.0\.1:(\d+)/.exec(line)?.[1]
      if (port) break
    }
    expect(port).toBeTruthy()
    process.env.QUEUE_URL = 'http://127.0.0.1:' + port
    receiver = new DatabaseSync(queuePath)
    receiver.prepare('INSERT INTO queue_tasks(ticket_id,clinic,text,route,created_at) VALUES (?,?,?,?,?)')
      .run(submitted.id, submitted.clinic, 'Другая запись', 'ИТ', submitted.createdAt)
    takeOverTicket('dispatcher', submitted.id)
    decide('dispatcher', submitted.id, 'ИТ')

    await execute(claim()!)
    expect(ticketDetail(actor, submitted.id)).toMatchObject({
      status: 'queued', phase: 'delivery_conflict', attempts: 1, nextAttemptAt: null,
    })
    expect(report('dispatcher').find(row => row.clinic === 'МХЦ')?.pending).toBe(1)
    expect(retryDelivery('dispatcher')).toBe(0)
    expect(claim()).toBeNull()
    const otherWorker = await exec(process.execPath, [
      '--import', 'tsx', '--input-type=module', '-e',
      "import { claim } from './src/engine/jobs.ts'; process.stdout.write(String(claim() === null))",
    ], { env: process.env })
    expect(otherWorker.stdout.trim()).toBe('true')
    expect(() => retryAfterReconciliation(actor, submitted.id, 1)).toThrow()
    expect(receiver.prepare('SELECT text FROM queue_tasks').get()?.text).toBe('Другая запись')

    retryAfterReconciliation('dispatcher', submitted.id, 1)
    await execute(claim()!)
    expect(ticketDetail(actor, submitted.id)).toMatchObject({ phase: 'delivery_conflict', attempts: 2 })
    expect(() => retryAfterReconciliation('dispatcher', submitted.id, 1)).toThrow(/Состояние доставки/)
    expect(claim()).toBeNull()

    // The destination owner reconciles the single existing task using the local receipt.
    receiver.prepare('UPDATE queue_tasks SET text=? WHERE ticket_id=?').run(submitted.text, submitted.id)
    retryAfterReconciliation('dispatcher', submitted.id, 2)
    await execute(claim()!)
    expect(ticketDetail(actor, submitted.id)).toMatchObject({ status: 'delivered', attempts: 3 })
    expect(advance('it', submitted.id, 'delivered').status).toBe('in_progress')
    advance('it', submitted.id, 'in_progress')
    expect(ticketDetail(actor, submitted.id)).toMatchObject({ status: 'done', number: submitted.number })
    expect(report('dispatcher').find(row => row.clinic === 'МХЦ')?.pending).toBe(0)
    expect(receiver.prepare('SELECT count(*) AS n FROM queue_tasks').get()?.n).toBe(1)
  } finally {
    receiver?.close()
    if (previousUrl === undefined) delete process.env.QUEUE_URL
    else process.env.QUEUE_URL = previousUrl
    if (queue.exitCode === null && queue.signalCode === null) {
      const exited = once(queue, 'exit')
      queue.kill('SIGTERM')
      await exited
    }
  }
})
