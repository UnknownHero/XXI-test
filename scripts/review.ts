// Black-box acceptance client. Use scripts/review.sh to allocate/clean the isolated project.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { array, object, string } from './lib/json.ts'

const [project, ...extra] = process.argv.slice(2)
if (extra.length || !/^clinic-review-[a-z0-9]{8}$/.test(project ?? ''))
  throw Error('Запустите ./scripts/review.sh')
const compose = ['compose', '-p', project, '-f', 'compose.yaml', '-f', 'compose.demo.yaml']
const stack = (...args: string[]) =>
  execFileSync('docker', [...compose, ...args], { encoding: 'utf8' }).trim()
const start = (...args: string[]) =>
  execFileSync('docker', [...compose, ...args], { stdio: ['ignore', 2, 2] })
const inWeb = (...args: string[]): unknown =>
  JSON.parse(stack('exec', '-T', 'web', 'node', ...args))
const key = (actor: string) =>
  string(
    object(inWeb('--import', 'tsx', 'scripts/api-key.ts', 'create', actor), 'credentials').apiKey,
    'apiKey',
  )
const probe = (command: string) => inWeb('--no-warnings', 'scripts/review/probe.ts', command)
const rows = (command: string) => array(probe(command), command).map((row) => object(row, command))
const tasks = () =>
  array(object(probe('tasks'), 'receiver').tasks, 'tasks').map((row) => object(row, 'task'))
const report = () =>
  Object.fromEntries(rows('report').map((row) => [string(row.clinic, 'clinic'), row.pending]))
const expected = (mhc: number, child: number) => ({
  МХЦ: mhc,
  Детская: child,
  Реабилитация: 0,
  Стоматология: 0,
  Диагностика: 0,
})
async function until(description: string, ready: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 45_000
  do {
    if (await ready()) return
    await sleep(250)
  } while (Date.now() < deadline)
  throw Error('Не дождались: ' + description)
}

start('up', '-d', '--wait', '--build', 'web', 'queue')
const endpoint = stack('port', 'web', '3000')
assert.match(endpoint, /^127\.0\.0\.1:[0-9]+$/)
const base = `http://${endpoint}/api/v1/requests`
console.log('API URL (временный): ' + base)
async function request(actor: string, path: string, expectedStatus: number, body?: object) {
  const r = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-API-Key': actor, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  })
  assert.equal(
    r.status,
    expectedStatus,
    `${path || '/requests'}: HTTP ${r.status}, ожидался ${expectedStatus}`,
  )
  return object(await r.json(), 'API response')
}
const admin = key('admin_mhc'),
  child = key('admin_child'),
  dispatcher = key('dispatcher')
const receipt = async (n: string) =>
  object((await request(dispatcher, '/' + encodeURIComponent(n), 200)).receipt, 'receipt')
async function register(
  actor: string,
  eventId: string,
  clinic: string,
  text: string,
  replay = false,
) {
  const r = await request(actor, '', replay ? 200 : 201, { eventId, clinic, text }),
    card = object(r.receipt, 'receipt')
  assert.equal(r.duplicate, replay)
  assert.equal(card.status, 'registered')
  assert.equal(card.deliveryStatus, 'pending')
  assert.equal(card.acknowledgedAt, null)
  const n = string(card.number, 'number')
  assert.match(n, /^E\d{2,19}$/)
  return n
}
probe('down')
const printer = 'Не печатает принтер регистратуры'
const n1 = await register(admin, 'E01', 'МХЦ', printer),
  n2 = await register(child, 'E02', 'Детская', 'Протекает кран в подсобке'),
  n3 = await register(admin, 'E03', 'МХЦ', 'В кабинете опять проблема')
assert.equal(await register(admin, 'E01', 'МХЦ', printer, true), n1)
assert.equal(new Set([n1, n2, n3]).size, 3)
await request(child, '/' + n1, 404)
assert.equal(rows('registrations')[0].n, 3)
console.log(
  `worker выключен: HTTP 201/${n1}, 201/${n2}, 201/${n3}, 200/${n1}; три строки в tickets; чужая квитанция → 404`,
)

start('up', '-d', '--build', 'worker')
async function choose(n: string, route: string, note: string) {
  let version: unknown
  await until('рекомендация ' + n, async () => {
    const r = await receipt(n)
    if (r.status !== 'review') return false
    assert.equal(r.route, null)
    assert.equal(r.suggestion, route)
    assert.equal(r.suggestionSource, 'Локальный имитатор')
    string(r.reply, 'reply')
    version = r.decisionVersion
    assert.ok(typeof version === 'number' && Number.isSafeInteger(version) && version >= 0)
    return true
  })
  const card = object(
    (await request(dispatcher, `/${n}/decisions`, 200, { route, note, expectedVersion: version }))
      .receipt,
    'decision',
  )
  assert.equal(card.decidedBy, 'dispatcher')
  assert.equal(card.deliveryStatus, 'pending')
}
const question = 'Что произошло и в каком кабинете?'
await choose(n1, 'ИТ', 'Подтверждаю')
await choose(n2, 'Эксплуатация', 'Подтверждаю')
await choose(n3, 'Уточнение', question)
await until('обе службы получили 503', () => rows('failed')[0].n === 2)
assert.equal(tasks().length, 0)
assert.deepEqual(report(), expected(2, 1))
console.log(
  'решения сотрудника: ИТ / Эксплуатация / вопрос; очередь 503, задач 0; SQL:',
  JSON.stringify(report()),
)

start('stop', 'worker')
probe('drop_ack')
start('start', 'worker')
await until(
  'подтверждены обе доставки',
  async () =>
    (await receipt(n1)).deliveryStatus === 'delivered' &&
    (await receipt(n2)).deliveryStatus === 'delivered',
)
const delivered = tasks()
assert.equal(delivered.length, 2)
assert.equal(new Set(delivered.map((t) => t.ticket_id)).size, 2)
assert.ok(delivered.some((t) => t.clinic === 'МХЦ' && t.route === 'ИТ' && t.text === printer))
assert.ok(
  delivered.some(
    (t) =>
      t.clinic === 'Детская' &&
      t.route === 'Эксплуатация' &&
      t.text === 'Протекает кран в подсобке',
  ),
)
for (const n of [n1, n2]) string((await receipt(n)).acknowledgedAt, 'ACK')
const open = await receipt(n3)
assert.equal(open.currentQuestion, question)
assert.equal(open.deliveryStatus, 'pending')
const attempts = rows('attempts')
assert.equal(attempts.length, 2)
assert.ok(attempts.every((t) => typeof t.attempts === 'number' && t.attempts >= 3))
assert.deepEqual(report(), expected(1, 0))
console.log(
  'после перезапуска и потери ACK: уникальных задач 2, E03 ждёт автора; SQL:',
  JSON.stringify(report()),
)
console.log('PASS • технические пункты ТЗ на изолированном Compose-стенде')
