import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { localWeb } from '../scripts/tests/local-web.ts'
import { localReceiver, until } from '../scripts/tests/receiver.ts'

// Black box: the only control surfaces are account credentials, HTTP and the process lifecycle.
test(
  'Ручное решение по HTTP: повтор, устаревшая вкладка и потеря ACK с перезапуском worker',
  { timeout: 45000 },
  async (t) => {
    const { base, start, temp, keyCommand } = await localWeb(t, { AUTO_DISPATCH: 'false' })
    const author = keyCommand('create', 'admin_mhc').apiKey
    const peer = keyCommand('create', 'admin_child').apiKey
    const dispatcher = keyCommand('create', 'dispatcher').apiKey
    const api = base + '/api/v1/requests'
    const request = (key: string, path: string, data?: object) =>
      fetch(api + path, {
        method: data ? 'POST' : 'GET',
        headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
        body: data && JSON.stringify(data),
      })
    const event = { eventId: 'external-77', clinic: 'МХЦ', text: 'Не печатает принтер' }
    const race = await Promise.all(Array.from({ length: 5 }, () => request(author, '', event)))
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 200, 200, 200, 201])
    const registrations = await Promise.all(race.map((r) => r.json()))
    const first = registrations[0].receipt
    assert.ok(
      registrations.every(
        (r) => r.receipt.number === first.number && r.receipt.deliveryStatus === 'pending',
      ),
    )
    const path = '/' + first.number
    const receipt = async () => (await (await request(dispatcher, path)).json()).receipt
    const choose = (key: string, route: string, expectedVersion: number, note = '') =>
      request(key, path + '/decisions', { route, expectedVersion, note })
    const queue = await localReceiver(start, temp)
    await queue.mode('drop_ack')
    const worker = () =>
      start(['--import', 'tsx', 'scripts/worker.ts'], {
        QUEUE_URL: queue.url,
        QUEUE_KEY: queue.key,
        MODEL_DELAY_MS: '0',
        QUEUE_TIMEOUT_MS: '500',
        LEASE_MS: '1200',
        RETRY_BASE_MS: '1800',
      })
    const original = worker()
    await until('рекомендация без назначения', async () => (await receipt()).status === 'review')
    const proposed = await receipt()
    assert.equal(proposed.suggestion, 'ИТ')
    assert.ok(proposed.reply)
    assert.equal(proposed.suggestionSource, 'Локальный имитатор')
    assert.equal(proposed.route, null)
    assert.equal(proposed.decidedBy, null)
    assert.equal((await queue.tasks()).length, 0)
    assert.equal((await choose(author, 'ИТ', proposed.decisionVersion)).status, 403)
    const asked = await choose(
      dispatcher,
      'Уточнение',
      proposed.decisionVersion,
      'Где именно неисправность?',
    )
    assert.equal(asked.status, 200)
    const question = (await asked.json()).receipt
    assert.equal(question.currentQuestion, 'Где именно неисправность?')
    assert.equal(question.decidedBy, 'dispatcher')
    const answer = {
      text: 'Не принтер: протекает кран рядом с ним.',
      expectedVersion: question.decisionVersion,
    }
    assert.equal((await request(peer, path + '/clarifications', answer)).status, 404)
    assert.equal((await request(author, path + '/clarifications', answer)).status, 200)
    assert.equal((await request(author, path + '/clarifications', answer)).status, 409)
    await until('новая версия того же review', async () => (await receipt()).status === 'review')
    assert.equal((await choose(dispatcher, 'ИТ', proposed.decisionVersion)).status, 409)
    assert.equal((await queue.tasks()).length, 0)
    const approved = await choose(
      dispatcher,
      'Эксплуатация',
      (await receipt()).decisionVersion,
      'Проверен ответ автора',
    )
    assert.equal(approved.status, 200)
    await until(
      'задача записана, подтверждение потеряно',
      async () =>
        (await queue.tasks()).length === 1 && (await receipt()).deliveryStatus === 'pending',
    )
    const stopped = once(original, 'exit')
    original.kill('SIGKILL')
    await stopped
    await queue.mode('up')
    worker()
    await until(
      'после рестарта получено подтверждение',
      async () => (await receipt()).deliveryStatus === 'delivered',
    )
    const final = await receipt()
    assert.equal(final.registeredAt, first.registeredAt)
    assert.ok(final.acknowledgedAt)
    assert.equal(final.route, 'Эксплуатация')
    const tasks = await queue.tasks()
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].ticket_id, first.number)
    assert.equal(tasks[0].route, final.route)
    const replay = await request(author, '', event)
    assert.equal(replay.status, 200)
    assert.equal((await replay.json()).receipt.number, first.number)
    assert.equal((await request(peer, path)).status, 404)
    t.diagnostic(
      'Один номер при 5 одновременных POST; после уточнения старая версия → 409, свежая → 200; после потери ACK и SIGKILL у получателя 1 задача.',
    )
  },
)
