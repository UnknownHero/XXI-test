import { strict as assert } from 'node:assert'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { TestContext } from 'node:test'

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, 'exit')
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 4000)
  try {
    await exit
  } finally {
    clearTimeout(timer)
  }
}

// Each test starts the production HTTP adapter on a kernel-assigned port.
// Only the test controls process configuration and the temporary database.
export async function localWeb(t: TestContext, settings: Record<string, string> = {}) {
  const temp = await mkdtemp(join(tmpdir(), 'xxi-api-'))
  const dbPath = join(temp, 'requests.sqlite')
  const env = {
    PATH: process.env.PATH,
    HOST: '127.0.0.1',
    PORT: '0',
    DB_PATH: dbPath,
    AGENT_MODE: 'fixture',
    ...settings,
  }
  const children: ChildProcess[] = []
  function start(args: string[], overrides: Record<string, string> = {}) {
    const child = spawn(process.execPath, args, {
      env: { ...env, ...overrides },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    children.push(child)
    return child
  }
  t.after(async () => {
    await Promise.all(children.map(stop))
    await rm(temp, { recursive: true, force: true })
  })
  const keyCommand = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, ['--import', 'tsx', 'scripts/api-key.ts', ...args], {
        env,
        encoding: 'utf8',
      }),
    )
  const web = start(['.output/server/index.mjs'])
  let base = ''
  for await (const line of createInterface({ input: web.stdout })) {
    const address = line.match(/http:\/\/127\.0\.0\.1:\d+/)
    if (address) {
      base = address[0]
      break
    }
  }
  assert.ok(base, 'Соберите production-сервер командой npm run build.')
  t.diagnostic('API URL (временный, внутри теста): ' + base + '/api/v1/requests')
  return { base, temp, dbPath, keyCommand, start }
}
