import { expect, test } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { clarify, createTicket, decide, ticketDetail } from '../src/engine/api'
import { newChat, confirmChat, say } from '../src/chat'
import { getDb } from '../src/engine/db'
import { claim, execute } from '../src/engine/jobs'
import { setSettings } from '../src/engine/telemetry'
import { dispatcherReply, takeOverTicket } from '../src/manual'
import { hydratedTicketDetail } from '../src/typed-details'
import { templateDestination } from '../src/engine/template-destination'

const author = 'admin_mhc'
let temp: string
let previous: string | undefined
let previousUrl: string | undefined
test.beforeEach(() => {
  previous = process.env.DB_PATH
  previousUrl = process.env.KNOWLEDGE_URL
  temp = mkdtempSync(join(tmpdir(), 'desk-responder-'))
  process.env.DB_PATH = join(temp, 'app.sqlite')
  delete process.env.KNOWLEDGE_URL
})
test.afterEach(() => {
  getDb().close()
  if (previous === undefined) delete process.env.DB_PATH
  else process.env.DB_PATH = previous
  if (previousUrl === undefined) delete process.env.KNOWLEDGE_URL
  else process.env.KNOWLEDGE_URL = previousUrl
  rmSync(temp, { recursive: true, force: true })
})
async function run(id: string) {
  const job = claim()
  expect(job?.id).toBe(id)
  await execute(job!)
  return ticketDetail(author, id)
}
test('Недостающие факты уточняются у автора, заполненная заявка расходников направляется в Эксплуатацию', async () => {
  const ticket = createTicket(author, 'S', 'МХЦ', 'Нужны шприцы')
  const ask = await run(ticket.id)
  expect(ask).toMatchObject({
    suggestedResponder: 'applicant',
    status: 'requested_info',
    phase: 'author_wait',
    originalText: 'Нужны шприцы',
  })
  expect(ask.currentQuestion).toMatch(/вид.*количество.*дат/iu)
  expect(ask.history.filter((h) => h.speaker === 'agent').map((h) => h.text)).toEqual([
    ask.currentQuestion,
  ])
  const text = 'Инсулиновые 1 мл, 50 шт. к пятнице'
  clarify(author, ticket.id, text)
  const routed = await run(ticket.id)
  expect(routed).toMatchObject({
    number: ticket.number,
    suggestedResponder: 'service',
    route: 'Эксплуатация',
    phase: 'delivery_wait',
    currentQuestion: null,
  })
  expect(routed.history.filter((h) => h.speaker === 'applicant').map((h) => [h.recipient, h.text])).toEqual([
    ['system', ticket.originalText],
    ['agent', text],
  ])
  expect(routed.history.filter((h) => h.status === 'question_sent')).toHaveLength(1)
  expect(routed.history.filter((h) => h.status === 'route_confirmed')).toHaveLength(1)
})

test('Уже собранный шаблон чата и опубликованная правка карточки учитываются при маршрутизации', async () => {
  const card = {
    id: 'syringes',
    title: 'Заказ шприцев',
    description: 'Собрать сведения для заказа',
    fields: ['Вид шприцев', 'Количество', 'К какой дате нужны'],
  }
  const server = createServer((req, res) => {
    expect(req.url).toBe('/navigation')
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([card]))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    process.env.KNOWLEDGE_URL = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const chat = newChat(author)
    const complete = await say(author, chat.id, 'Шприцы 5 мл, 30 шт к пятнице', 'one')
    const registered = confirmChat(author, chat.id, complete.draftVersion!)
    setSettings({ autoDispatch: false })
    const ticket = await run(registered.ticketId!)
    expect(ticket).toMatchObject({ phase: 'dispatcher_route_wait', suggestion: 'Эксплуатация' })
    setSettings({ autoDispatch: true })
    expect(ticket.number).toBe(chat.number)
    expect(ticket.chatMessages.every((m) => m.at !== null)).toBe(true)
    card.fields = ['Подразделение']
    const form = createTicket(author, 'new-fields', 'МХЦ', 'Нужны шприцы')
    const question = (await run(form.id)).currentQuestion!
    expect(question).toContain('Подразделение')
    expect(question).not.toMatch(/дат|количест/iu)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
})
test('Старые review с NULL фазой и вопросом диспетчера повторно разбираются по разу; ручной режим сохраняется', async () => {
  const db = getDb()
  for (const phase of [null, 'dispatcher_question_wait']) {
    const t = createTicket(author, 'old' + phase, 'МХЦ', 'Нужны шприцы')
    db.prepare(
      "UPDATE tickets SET phase=?,status='review',suggestion='Уточнение',reply='Закупка или пополнение?' WHERE id=?",
    ).run(phase, t.id)
    setSettings({ autoDispatch: false })
    expect(claim()).toBeNull()
    setSettings({ autoDispatch: true })
    const after = await run(t.id)
    expect(after.currentQuestion).toMatch(/вид.*количество.*дат/iu)
    expect(after.history.filter((h) => h.status === 'reanalysis_wait')).toHaveLength(1)
    expect(claim()).toBeNull()
  }
  const offline = createTicket(author, 'off', 'МХЦ', 'Нужны шприцы')
  setSettings({ autoDispatch: false })
  expect((await run(offline.id)).phase).toBe('dispatcher_question_wait')
  setSettings({ autoDispatch: true })
  // This fresh review has an explicit recipient and stays where the operator requested.
  expect(claim()).toBeNull()
  const held = takeOverTicket(author, offline.id)
  expect(held.dispatcherClaimed).toBe(false)
  expect(takeOverTicket('dispatcher', offline.id).dispatcherClaimed).toBe(true)
  expect(
    takeOverTicket('dispatcher', offline.id).history.filter(
      (h) => h.status === 'dispatcher_claimed',
    ),
  ).toHaveLength(1)
  decide('dispatcher', offline.id, 'Уточнение', 'Какой кабинет?')
  const answered = clarify(author, offline.id, 'Кабинет 9')
  expect(answered).toMatchObject({ manual: true, phase: 'manual_review' })
  expect(claim()).toBeNull()
})

test('Рабочий Pi-адаптер передаёт поля проверенного индекса, фактический вопрос и ответ автора', async () => {
  const submitted = createTicket(author, 'real-contract', 'МХЦ', 'Нужны шприцы')
  const seen: {
    text: string
    knowledge: { cards: { fields: string[] }[] }
    lastQuestion?: string
  }[] = []
  const fields = ['Вид шприцев', 'Количество', 'К какой дате нужны']
  const question = 'Укажите вид, количество и дату потребности.'
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/navigation')
      return void res.end(
        JSON.stringify([
          { id: 'syringes', title: 'Заказ шприцев', description: 'Сведения для заказа.', fields },
        ]),
      )
    if (req.url !== '/route') return void res.writeHead(404).end()
    let data = ''
    for await (const part of req) data += part
    seen.push(JSON.parse(data))
    const first = seen.length === 1
    res.end(
      JSON.stringify({
        route: 'Уточнение',
        responder: first ? 'applicant' : 'dispatcher',
        reply: first ? question : 'Определите службу обеспечения.',
        reason: 'Тест адресата.',
        needsReview: true,
        provider: 'openai-codex',
        model: 'gpt-6-luna',
        thinking: 'medium',
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const worker = spawn(process.execPath, ['--import', 'tsx', 'scripts/worker.ts'], {
    env: {
      ...process.env,
      AGENT_MODE: 'pi',
      PI_MODEL: 'gpt-6-luna',
      PI_THINKING: 'medium',
      AGENT_KEY: 'test',
      AGENT_URL: base,
      KNOWLEDGE_URL: base,
    },
    stdio: 'ignore',
  })
  const stop = once(worker, 'exit')
  try {
    await expect.poll(() => ticketDetail(author, submitted.id).currentQuestion).toMatch(/вид.*количество.*дат/iu)
    const actualQuestion = ticketDetail(author, submitted.id).currentQuestion
    clarify(author, submitted.id, 'Вид шприцев — стандартные 1 мл\nКоличество — 50\nК какой дате нужны — 2026-12-11')
    await expect
      .poll(() => ticketDetail(author, submitted.id).suggestedResponder)
      .toBe('service')
    expect(ticketDetail(author, submitted.id).route).toBe('Эксплуатация')
    expect(seen).toHaveLength(2)
    expect(seen[0].knowledge.cards[0].fields).toEqual(fields)
    expect(seen[0].lastQuestion).toBeUndefined()
    expect(seen[1].lastQuestion).toBe(actualQuestion)
    expect(seen[1].text).toContain('Количество — 50')
  } finally {
    worker.kill('SIGTERM')
    await stop
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
})

test('E06: три стандартных шприца, ошибка даты и исправление в чате и карточке; открытие старой заявки не повторяет вопрос', async () => {
  const card = {
    id: 'syringes',
    title: 'Заказ шприцев',
    description: 'Собрать сведения.',
    fields: ['К какой дате нужны', 'Вид шприцев', 'Количество'],
    fieldSpecs: [
      { label: 'К какой дате нужны', type: 'date' },
      { label: 'Вид шприцев', type: 'text' },
      { label: 'Количество', type: 'number', min: 1, integer: true },
    ],
  }
  const server = createServer((_req, res) =>
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([card])),
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    process.env.KNOWLEDGE_URL = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const text = 'Нужны 3 шприца стандартных'
    const chat = newChat(author)
    const first = await say(author, chat.id, text, '1')
    expect(first.template?.answers).toMatchObject({
      Количество: '3',
      'Вид шприцев': expect.stringMatching(/стандарт/iu),
    })
    expect(first.template?.missingFields).toEqual(['К какой дате нужны'])
    expect(first.draft).toBeNull()
    const invalid = await say(author, chat.id, 'К какой дате нужны — 31.02.2027', '2')
    expect(invalid.template?.errors?.['К какой дате нужны']).toBeTruthy()
    expect(invalid.template?.answers?.['Количество']).toBe('3')
    expect(invalid.draft).toBeNull()
    const repaired = await say(author, chat.id, 'К какой дате нужны — 2027-01-15', '3')
    expect(repaired.draft).toContain('Количество — 3')
    expect(repaired.template?.errors).toEqual({})

    const form = createTicket(author, 'E06-example', 'МХЦ', text)
    const ask = await run(form.id)
    expect(ask.template?.missingFields).toEqual(['К какой дате нужны'])
    const question = ask.currentQuestion
    const db = getDb()
    db.prepare('UPDATE tickets SET fieldState=NULL WHERE id=?').run(form.id)
    const prefilled = await hydratedTicketDetail(author, form.id)
    expect(prefilled.template?.answers).toMatchObject({
      Количество: '3',
      'Вид шприцев': expect.stringMatching(/стандарт/iu),
    })
    expect(db.prepare('SELECT fieldState FROM tickets WHERE id=?').get(form.id)?.fieldState).toBeNull()
    expect(prefilled.currentQuestion).toBe(question)
    expect(prefilled.history).toEqual(ask.history)
    expect(claim()).toBeNull()
    clarify(author, form.id, 'К какой дате нужны — 31.02.2027')
    const rejected = await run(form.id)
    expect(rejected.template?.errors?.['К какой дате нужны']).toBeTruthy()
    expect(rejected.currentQuestion).toMatch(/исправьте/iu)
    clarify(author, form.id, 'К какой дате нужны — 2027-01-15')
    expect(await run(form.id)).toMatchObject({phase: 'delivery_wait', route: 'Эксплуатация', suggestedResponder: 'service'})
  } finally {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
})
test('Свободное сообщение диспетчера и перехват чужого шага сохраняют логистику, включая завершённую задачу', () => {
  const t = createTicket(author, 'dispatcher-speech', 'МХЦ', 'Нужны материалы')
  takeOverTicket('dispatcher', t.id)
  decide('dispatcher', t.id, 'Уточнение', 'До какой даты?')
  const claimed = takeOverTicket('dispatcher', t.id)
  expect(claimed.phase).toBe('manual_review')
  const body = 'Согласовал выдачу, доставку подтвердят отдельно.'
  expect(dispatcherReply('dispatcher', t.id, body, 'm1').phase).toBe('manual_review')
  expect(
    dispatcherReply('dispatcher', t.id, body, 'm1').history.filter(
      (h) => h.status === 'dispatcher_replied',
    ),
  ).toHaveLength(1)
  expect(() => dispatcherReply('dispatcher', t.id, 'Другое', 'm1')).toThrow()
  expect(() => dispatcherReply(author, t.id, 'Нельзя', 'm2')).toThrow()
  for (const [status, phase] of [
    ['queued', 'delivery_started'],
    ['in_progress', 'in_progress'],
    ['done', 'done'],
  ]) {
    const row = createTicket(author, 'r-' + status, 'МХЦ', 'Принтер')
    const db = getDb()
    db.prepare("UPDATE tickets SET status=?,phase=?,route='ИТ',attempts=1 WHERE id=?").run(
      status,
      phase,
      row.id,
    )
    const head = takeOverTicket('dispatcher', row.id)
    expect(head).toMatchObject({ status, phase, route: 'ИТ', attempts: 1, dispatcherClaimed: true })
    const after = dispatcherReply('dispatcher', row.id, 'Сообщение по заявке', status)
    expect(after).toMatchObject({ status, phase, route: 'ИТ', attempts: 1 })
    expect(after.history.at(-1)).toMatchObject({
      speaker: 'dispatcher',
      text: 'Сообщение по заявке',
    })
  }
})

test('Ответ Pi с готовым маршрутом не обходит проверку введённого отрицательного количества', async () => {
  const seed = {
    id: 'syringes',
    title: 'Заказ шприцев',
    description: 'Собрать сведения.',
    fields: ['Количество'],
    fieldSpecs: [{ label: 'Количество', type: 'number', integer: true, min: 1 }],
  }
  const text = 'Количество — -2\nНужны шприцы'
  const t = createTicket(author, 'typed-service', 'МХЦ', text)
  const upstream: Record<string, unknown>[] = []
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/navigation') return void res.end(JSON.stringify([seed]))
    if (req.url !== '/route') return void res.writeHead(404).end()
    let raw = ''
    for await (const chunk of req) raw += chunk
    upstream.push(JSON.parse(raw))
    // The local validator must reject the explicitly invalid user input even when Pi misreads the sign.
    res.end(
      JSON.stringify({
        reply: 'Назначьте службу.',
        responder: 'dispatcher',
        route: 'Уточнение',
        needsReview: true,
        reason: 'Сведения собраны.',
        templateId: 'syringes',
        fieldAnswers: { Количество: 2 },
        fieldErrors: {},
        provider: 'openai-codex',
        model: 'gpt-6-luna',
        thinking: 'medium',
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const worker = spawn(process.execPath, ['--import', 'tsx', 'scripts/worker.ts'], {
    env: {
      ...process.env,
      AGENT_MODE: 'pi',
      PI_MODEL: 'gpt-6-luna',
      PI_THINKING: 'medium',
      AGENT_KEY: 'test',
      AGENT_URL: base,
      KNOWLEDGE_URL: base,
    },
    stdio: 'ignore',
  })
  const stop = once(worker, 'exit')
  try {
    await expect.poll(() => ticketDetail(author, t.id).phase).toBe('author_wait')
    const after = ticketDetail(author, t.id)
    expect(after.currentQuestion).toMatch(/исправьте.*количество/iu)
    expect(after.template?.errors?.['Количество']).toBeTruthy()
    expect(after.template?.answers?.['Количество']).toBeUndefined()
    expect(upstream).toHaveLength(1)
  } finally {
    worker.kill('SIGTERM')
    await stop
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
})

test('У шаблона расходников автоматический адресат появляется только после верификации и проверки всех значений', () => {
  const values = { 'К какой дате нужны': '2026-12-11', 'Вид шприцев': 'стандартные', 'Количество': '3' }
  const template = { id: 'syringes', status: 'verified', fields: Object.keys(values), answers: values, missingFields: [] }
  expect(templateDestination(template)).toBe('Эксплуатация')
  expect(templateDestination({ ...template, status: 'proposed' })).toBeNull()
  expect(templateDestination({ ...template, id: 'unrelated' })).toBeNull()
  expect(templateDestination({ ...template, missingFields: ['Количество'] })).toBeNull()
  expect(templateDestination({ ...template, answers: { ...values, 'Количество': '-3' } })).toBeNull()
  expect(templateDestination({ ...template, answers: { ...values, 'К какой дате нужны': '2026-02-31' } })).toBeNull()
})
