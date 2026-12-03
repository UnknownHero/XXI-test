import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { localReceiver, until } from '../scripts/tests/receiver.ts'
import { localWeb } from '../scripts/tests/local-web.ts'
import type { RequestReceipt } from '../src/domain/ticket-card.ts'

interface Input {
  eventId: string
  clinic: string
  text: string
  expected: string
}

test(
  'Примеры задания от HTTP-регистрации до подтверждения доставки',
  { timeout: 45_000 },
  async (t) => {
    const { base, temp, dbPath, keyCommand, start } = await localWeb(t)
    const inputs: Input[] = JSON.parse(await readFile('fixtures/events.json', 'utf8'))
    const report = await readFile('report.sql', 'utf8')

    const mhc = keyCommand('create', 'admin_mhc').apiKey
    const child = keyCommand('create', 'admin_child').apiKey
    const dispatcher = keyCommand('create', 'dispatcher').apiKey
    const db = new DatabaseSync(dbPath, { readOnly: true })
    t.after(() => db.close())

    const {
      key: queueKey,
      url: queueUrl,
      mode: queueMode,
      tasks,
    } = await localReceiver(start, temp)
    assert.equal((await fetch(queueUrl + '/tasks')).status, 401)
    await queueMode('down')

    const numbers = new Map<string, string>()
    for (const { expected, ...event } of inputs) {
      const isReplay = expected === 'Ранее принятая заявка'
      const response = await fetch(base + '/api/v1/requests', {
        method: 'POST',
        headers: {
          'X-API-Key': event.clinic === 'МХЦ' ? mhc : child,
          'content-type': 'application/json',
        },
        body: JSON.stringify(event),
      })
      assert.equal(response.status, isReplay ? 200 : 201)
      const { receipt, duplicate } = await response.json()
      assert.equal(duplicate, isReplay)
      assert.equal(receipt.clinic, event.clinic)
      assert.equal(receipt.deliveryStatus, 'pending')
      assert.equal(receipt.status, 'registered')
      if (isReplay) assert.equal(receipt.number, numbers.get(event.eventId))
      else numbers.set(event.eventId, receipt.number)
      t.diagnostic(
        event.eventId +
          ' · HTTP ' +
          response.status +
          ' · квитанция ' +
          receipt.number +
          (duplicate ? ' · повтор' : ' · зарегистрирована'),
      )
    }
    assert.equal(db.prepare('SELECT count(*) AS n FROM tickets').get()!.n, 3)

    start(['--import', 'tsx', 'scripts/worker.ts'], {
      QUEUE_URL: queueUrl,
      QUEUE_KEY: queueKey,
      MODEL_DELAY_MS: '0',
      RETRY_BASE_MS: '350',
    })
    const historyCount = (phase: string, sample: string) =>
      Number(
        db
          .prepare(
            'SELECT COUNT(DISTINCT ticketId) AS n FROM ticket_history WHERE status = ? AND note LIKE ?',
          )
          .get(phase, '%' + sample + '%')!.n,
      )
    await until(
      'обе службы получили 503; вопрос доставлен автору',
      () =>
        historyCount('delivery_retry', 'HTTP 503') === 2 && historyCount('author_wait', '') === 1,
    )

    const readReceipt = async (number: string, key: string): Promise<RequestReceipt> => {
      const response = await fetch(base + '/api/v1/requests/' + number, {
        headers: { 'X-API-Key': key },
      })
      assert.equal(response.status, 200)
      return (await response.json()).receipt
    }
    for (const input of inputs.filter((item) => item.expected !== 'Ранее принятая заявка')) {
      const receipt = await readReceipt(numbers.get(input.eventId)!, dispatcher)
      assert.equal(receipt.suggestion, input.expected)
      assert.equal(receipt.route, input.expected === 'Уточнение' ? null : input.expected)
      assert.equal(receipt.status, input.expected === 'Уточнение' ? 'requested_info' : 'queued')
      assert.equal(receipt.deliveryStatus, 'pending')
      assert.ok(receipt.reply)
      t.diagnostic(
        input.eventId + ' · ' + receipt.suggestion + ' · ' + receipt.status + ' · ' + receipt.reply,
      )
    }
    const pending = () =>
      Object.fromEntries(
        db
          .prepare(report)
          .all()
          .map((row) => [String(row.clinic), Number(row.pending)]),
      )
    const pendingBefore = { МХЦ: 2, Детская: 1, Реабилитация: 0, Стоматология: 0, Диагностика: 0 }
    assert.deepEqual(pending(), pendingBefore)
    assert.equal((await tasks()).length, 0)
    t.diagnostic('Очередь 503 · задач 0 · report.sql ' + JSON.stringify(pending()))

    // Receiver commits each row and drops its first HTTP response. The automatic
    // retry must acknowledge the original receiver row with the same ticket_id.
    await queueMode('drop_ack')
    await until(
      'очередь приняла задачи и потеряла оба подтверждения',
      async () =>
        (await tasks()).length === 2 &&
        historyCount('delivery_retry', 'Нет подтверждения от очереди') === 2,
    )
    await queueMode('up')
    await until(
      'повтор доставки подтверждён для обеих служб',
      () => historyCount('delivered', '') === 2,
    )
    const received = (await tasks())
      .map(({ ticket_id, clinic, text, route }) => ({ ticket_id, clinic, text, route }))
      .sort((a, b) => a.ticket_id.localeCompare(b.ticket_id))
    const expectedTasks = inputs.slice(0, 2).map((input) => ({
      ticket_id: numbers.get(input.eventId),
      clinic: input.clinic,
      text: input.text,
      route: input.expected,
    }))
    assert.deepEqual(received, expectedTasks)
    for (const task of received)
      assert.equal((await readReceipt(task.ticket_id, dispatcher)).deliveryStatus, 'delivered')
    const unclear = await readReceipt(numbers.get('E03')!, mhc)
    assert.equal(unclear.phase, 'author_wait')
    assert.equal(unclear.deliveryStatus, 'pending')
    assert.ok(unclear.currentQuestion)
    assert.equal(unclear.currentQuestion, unclear.reply)
    assert.deepEqual(pending(), { ...pendingBefore, МХЦ: 1, Детская: 0 })
    t.diagnostic(
      'Очередь восстановлена после потери HTTP-подтверждений · уникальных задач 2 · report.sql ' +
        JSON.stringify(pending()),
    )
  },
)
