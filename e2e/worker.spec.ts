import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import {
  createTicket,
  decide,
  advance,
  report,
  retryDelivery,
  listTickets,
  ticketDetail,
} from '../src/engine/api.ts'
import { setSettings } from '../src/engine/telemetry'
import { getDb, transaction } from '../src/engine/db.ts'

async function freePort(): Promise<number> {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Нет тестового порта.')
  const closed = once(server, 'close')
  server.close()
  await closed
  return address.port
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, 'exit')
  child.kill('SIGKILL')
  await exit
}

test('две общие аренды, восстановление после остановки, сто заявок без повторной доставки', async () => {
  test.setTimeout(120000)
  const dir = mkdtempSync(join(tmpdir(), 'clinic-desk-worker-'))
  const previous = process.env.DB_PATH
  process.env.DB_PATH = join(dir, 'desk.sqlite')
  const db = getDb()
  setSettings({autoDispatch:false})
  const port = await freePort()
  const url = 'http://127.0.0.1:' + port
  const key = 'isolated-test-key'
  const headers = { 'X-Queue-Key': key, 'Content-Type': 'application/json' }
  const children: ChildProcess[] = []
  const env = {
    ...process.env,
    QUEUE_HOST: '127.0.0.1',
    QUEUE_PORT: String(port),
    QUEUE_URL: url,
    QUEUE_KEY: key,
    QUEUE_DB_PATH: join(dir, 'destination.sqlite'),
    MODEL_DELAY_MS: '220',
    LEASE_MS: '1600',
    QUEUE_TIMEOUT_MS: '900',
    RETRY_BASE_MS: '100',
  }
  function launch(script: string) {
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/' + script + '.ts'], {
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-2000)
    })
    child.on('exit', (code) => {
      if (code) console.error(script, code, stderr)
    })
    children.push(child)
    return child
  }
  async function changeMode(mode: string) {
    const res = await fetch(url + '/mode', {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode }),
    })
    expect(res.status).toBe(200)
  }
  const count = (status: string) =>
    Number(db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE status=?').get(status)!.n)
  try {
    // Триггер видит каждую выдачу аренды внутри транзакции. Опрос раз в N мс мог бы пропустить превышение.
    db.exec(`CREATE TABLE lease_audit (ticketId TEXT, owner TEXT, active INTEGER);
      CREATE TRIGGER audit_claim AFTER UPDATE OF leaseToken ON tickets
      WHEN NEW.leaseToken IS NOT NULL
      BEGIN
        INSERT INTO lease_audit SELECT NEW.id,NEW.leaseToken,COUNT(*) FROM tickets
        WHERE leaseUntil > CAST(unixepoch('subsec')*1000 AS INTEGER);
      END;`)
    const firstQueue = launch('queue')
    await expect
      .poll(
        async () => {
          try {
            return (await fetch(url + '/health')).status
          } catch {
            return 0
          }
        },
        { timeout: 10000 },
      )
      .toBe(200)
    expect((await fetch(url + '/tasks')).status).toBe(401)
    await changeMode('down')
    transaction(() => {
      for (let i = 0; i < 100; i++) {
        const receipt = createTicket(
          'admin_mhc',
          'burst-' + i,
          'МХЦ',
          'Принтер ' + i + ' не печатает',
        )
        expect(receipt.duplicate).toBe(false)
      }
    })
    expect(createTicket('admin_mhc', 'burst-0', 'МХЦ', 'Принтер 0 не печатает').duplicate).toBe(
      true,
    )
    expect(() => createTicket('admin_mhc', 'burst-0', 'МХЦ', 'Протекает кран')).toThrow()
    launch('worker')
    launch('worker')
    await expect
      .poll(
        () =>
          Number(
            db.prepare('SELECT COUNT(*) AS n FROM tickets WHERE leaseUntil > ?').get(Date.now())!.n,
          ),
        { intervals: [10], timeout: 10000 },
      )
      .toBe(2)
    const active = db
      .prepare('SELECT id,leaseToken FROM tickets WHERE leaseUntil > ? LIMIT 1')
      .get(Date.now())!
    const stoppedPid = Number(String(active.leaseToken).split(':')[0])
    const processToStop = children.find((child) => child.pid === stoppedPid)!
    expect(processToStop).toBeDefined()
    await stop(processToStop)
    launch('worker')
    await expect.poll(() => count('review'), { timeout: 50000, intervals: [80, 200] }).toBe(100)
    expect(
      Number(
        db.prepare('SELECT COUNT(*) AS n FROM lease_audit WHERE ticketId=?').get(active.id)!.n,
      ),
    ).toBeGreaterThanOrEqual(2)
    const recovered = ticketDetail('dispatcher', String(active.id))
    expect(recovered.phase).toBe('dispatcher_route_wait')
    const stages = recovered.history.map((h) => h.status)
    const interrupted = stages.indexOf('analysis_retry')
    expect(interrupted).toBeGreaterThan(0)
    expect(stages[interrupted - 1]).toBe('analysis_started')
    expect(stages[interrupted + 1]).toBe('analysis_started')
    expect(recovered.history[interrupted + 1].attempt).toBeGreaterThan(
      recovered.history[interrupted].attempt!,
    )
    const tickets = listTickets('dispatcher')
    expect(tickets.every((ticket) => ticket.suggestion === 'ИТ')).toBe(true)
    expect(report('dispatcher').map((row) => row.pending)).toEqual([100, 0, 0, 0, 0])
    expect(listTickets('admin_child')).toHaveLength(0)
    expect(listTickets('it')).toHaveLength(0)
    decide('dispatcher', tickets[0].id, 'ИТ', '')
    await expect
      .poll(
        () => db.prepare('SELECT lastError FROM tickets WHERE id=?').get(tickets[0].id)!.lastError,
        { intervals: [100], timeout: 4000 },
      )
      .toContain('503')
    await changeMode('drop_ack')
    retryDelivery('dispatcher')
    transaction(() => {
      for (const ticket of tickets.slice(1)) decide('dispatcher', ticket.id, 'ИТ', '')
    })
    await expect.poll(() => count('delivered'), { timeout: 50000, intervals: [100, 220] }).toBe(100)
    await stop(firstQueue)
    launch('queue')
    await expect
      .poll(
        async () => {
          try {
            return (await fetch(url + '/health')).status
          } catch {
            return 0
          }
        },
        { timeout: 10000 },
      )
      .toBe(200)
    const destination = (await (await fetch(url + '/tasks', { headers })).json()) as {
      mode: string
      tasks: { ticket_id: string; clinic: string; text: string; route: string }[]
    }
    expect(destination.mode).toBe('drop_ack')
    expect(destination.tasks.map((task) => task.ticket_id).sort()).toEqual(
      tickets.map((t) => t.id).sort(),
    )
    const prior = destination.tasks[0]
    const ack = await fetch(url + '/tasks', {
      method: 'POST',
      headers,
      body: JSON.stringify(prior),
    })
    expect(ack.status).toBe(200)
    expect(await ack.json()).toEqual({ ticket_id: prior.ticket_id })
    const conflict = await fetch(url + '/tasks', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...prior, text: 'Другой текст с тем же номером' }),
    })
    expect(conflict.status).toBe(409)
    expect(
      Number(db.prepare('SELECT MIN(attempts) AS n FROM tickets').get()!.n),
    ).toBeGreaterThanOrEqual(2)
    expect(Number(db.prepare('SELECT MAX(active) AS n FROM lease_audit').get()!.n)).toBe(2)
    expect(
      db.prepare("SELECT DISTINCT substr(owner,1,instr(owner,':')-1) FROM lease_audit").all()
        .length,
    ).toBeGreaterThanOrEqual(2)
    expect(report('dispatcher').map((row) => row.pending)).toEqual([0, 0, 0, 0, 0])
    expect(listTickets('facilities')).toHaveLength(0)
    transaction(() => {
      for (const ticket of tickets) {
        expect(advance('it', ticket.id, 'delivered').status).toBe('in_progress')
        expect(advance('it', ticket.id, 'delivered').status).toBe('in_progress')
        expect(advance('it', ticket.id, 'in_progress').status).toBe('done')
      }
    })
    expect(count('done')).toBe(100)
  } finally {
    await Promise.all(children.map(stop))
    db.close()
    if (previous === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = previous
    rmSync(dir, { recursive: true, force: true })
  }
})
