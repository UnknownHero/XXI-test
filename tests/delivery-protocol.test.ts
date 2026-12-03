import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { deliver, inspectQueue, changeQueueMode } from '../src/features/delivery/queue-client.ts'

test('the sender verifies the receiver acknowledgement, task list and mode', async (t) => {
  let reply: unknown = {}
  const receiver = createServer((_, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(reply))
  })
  receiver.listen(0, '127.0.0.1')
  await once(receiver, 'listening')
  const address = receiver.address()
  assert.ok(address && typeof address !== 'string')
  const original = process.env.QUEUE_URL
  process.env.QUEUE_URL = 'http://127.0.0.1:' + address.port
  t.after(async () => {
    if (original === undefined) delete process.env.QUEUE_URL
    else process.env.QUEUE_URL = original
    await new Promise<void>((resolve) => receiver.close(() => resolve()))
  })
  const task = {
    ticket_id: 'E01',
    route: 'ИТ',
    clinic: 'МХЦ',
    text: 'Не печатает принтер',
  } as const
  reply = { ticket_id: 'E02' }
  await assert.rejects(deliver(task, 2000), /квитанция/i)
  reply = { ticket_id: task.ticket_id }
  await deliver(task, 2000)
  reply = { mode: 'up', tasks: [{ ticket_id: 'E01' }] }
  await assert.rejects(inspectQueue(), /список задач/)
  reply = { mode: 'up' }
  await assert.rejects(changeQueueMode('down'), /не подтвердил/)
})
