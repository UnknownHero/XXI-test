import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import type { localWeb } from './local-web.ts'

type Stack = Awaited<ReturnType<typeof localWeb>>
interface ReceivedTask {
  ticket_id: string
  clinic: string
  text: string
  route: string
}

export async function until(description: string, predicate: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await predicate()) return
    await sleep(60)
  }
  assert.fail('Истекло ожидание события «' + description + '».')
}

/** Separate process and database; neither sender code nor shared in-memory state is used as an oracle. */
export async function localReceiver(start: Stack['start'], temp: string) {
  const key = 'isolated-assignment-queue'
  const child = start(['--import', 'tsx', 'scripts/queue.ts'], {
    QUEUE_DB_PATH: join(temp, 'destination.sqlite'),
    QUEUE_KEY: key,
    QUEUE_PORT: '0',
  })
  let url = ''
  for await (const line of createInterface({ input: child.stdout })) {
    const address = line.match(/127\.0\.0\.1:\d+/)
    if (address) {
      url = 'http://' + address[0]
      break
    }
  }
  assert.ok(url, 'Receiver must announce its address')
  const headers = { 'X-Queue-Key': key, 'content-type': 'application/json' }
  return {
    url,
    key,
    async mode(mode: 'up' | 'down' | 'drop_ack') {
      assert.equal(
        (await fetch(url + '/mode', { method: 'POST', headers, body: JSON.stringify({ mode }) }))
          .status,
        200,
      )
    },
    async tasks(): Promise<ReceivedTask[]> {
      const response = await fetch(url + '/tasks', { headers })
      assert.equal(response.status, 200)
      return (await response.json()).tasks
    },
  }
}
