import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, linkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'

const dir = mkdtempSync(join(tmpdir(), 'clinic-browser-'))
// The browser and its worker share one temporary DB. Docker demo volumes stay intact.
const reservePort = async () => {
  const socket = createServer()
  await new Promise((resolve) => socket.listen(0, '127.0.0.1', resolve))
  return socket
}
const [queueSocket, knowledgeSocket] = await Promise.all([reservePort(), reservePort()])
const queuePort = queueSocket.address().port
const knowledgePort = knowledgeSocket.address().port
await Promise.all([queueSocket, knowledgeSocket].map(s => new Promise(resolve => s.close(resolve))))
const env = {
  ...process.env,
  AGENT_MODE: process.env.LIVE_PI === '1' ? 'pi' : 'fixture',
  HOST: '127.0.0.1',
  PORT: process.env.E2E_PORT || '48271',
  DB_PATH: join(dir, 'tickets.sqlite'),
  QUEUE_DB_PATH: join(dir, 'queue.sqlite'),
  QUEUE_HOST: '127.0.0.1',
  KNOWLEDGE_PORT: String(knowledgePort),
  KNOWLEDGE_URL: 'http://127.0.0.1:' + knowledgePort,
  KNOWLEDGE_KEY: 'test-knowledge',
  KNOWLEDGE_DIR: join(dir, 'knowledge'),
  QUEUE_PORT: String(queuePort),
  QUEUE_URL: 'http://127.0.0.1:' + queuePort,
  QUEUE_KEY: 'isolated-browser-queue',
  MODEL_DELAY_MS: '100',
  RETRY_BASE_MS: '400',
}
// Give Playwright only clinic-scoped API keys, never access to the stack's SQLite file.
const keys = Object.fromEntries(['admin_mhc', 'admin_child'].map(actor => {
  const result = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/api-key.ts', 'create', actor], { env, encoding: 'utf8' })
  return [actor, JSON.parse(result).apiKey]
}))
const keyFile = join(tmpdir(), `clinic-browser-keys-${env.PORT}.json`)
writeFileSync(join(dir, 'keys.json'), JSON.stringify(keys), { mode: 0o600 })
linkSync(join(dir, 'keys.json'), keyFile) // publish atomically; do not overwrite another stack's keys
const children = []
let stopping = false
async function stop(code) {
  if (stopping) return
  stopping = true
  const exits = children.map((child) =>
    child.exitCode !== null || child.signalCode
      ? Promise.resolve()
      : new Promise((resolve) => child.once('exit', resolve)),
  )
  children.forEach((child) => child.kill('SIGTERM'))
  const timer = setTimeout(() => children.forEach((child) => child.kill('SIGKILL')), 3000)
  await Promise.all(exits)
  clearTimeout(timer)
  rmSync(keyFile, { force: true })
  rmSync(dir, { recursive: true, force: true })
  process.exit(code)
}
for (const args of [
  ['knowledge/server.mjs'],
  ['--import', 'tsx', 'scripts/queue.ts'],
  ['--import', 'tsx', 'scripts/worker.ts'],
  ['.output/server/index.mjs'],
]) {
  const child = spawn(process.execPath, args, { env, stdio: 'inherit' })
  children.push(child)
  child.once('exit', (code) => {
    if (!stopping) void stop(code || 1)
  })
}
process.on('SIGINT', () => void stop(0))
process.on('SIGTERM', () => void stop(0))
