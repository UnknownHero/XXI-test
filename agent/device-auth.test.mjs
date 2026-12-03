import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { createDeviceAuth } from './device-auth.mjs'

const run = promisify(execFile)

test('SDK получает код от тестового провайдера; повторный процесс использует и обновляет сохранённый сеанс', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'clinic-pi-device-'))
  const script = fileURLToPath(new URL('./device-session.fixture.mjs', import.meta.url))
  const freshProcess = async (scenario) => {
    const { stdout } = await run(process.execPath, [script, dir, scenario], {
      env: { PATH: process.env.PATH, PI_CODING_AGENT_DIR: dir, PI_OFFLINE: '1' },
      timeout: 30000,
    })
    assert.equal(stdout.trim(), 'ok')
  }
  try {
    await freshProcess('login')
    await freshProcess('restart')
    const path = join(dir, 'auth.json')
    const record = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(record['openai-codex'].type, 'oauth')
    assert.equal(record['openai-codex'].refresh, 'synthetic-refresh-login')
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o077, 0)
    // Only the synthetic grant in this test's temporary file is expired.
    record['openai-codex'].expires = Date.now() - 60000
    await writeFile(path, JSON.stringify(record), { mode: 0o600 })
    await freshProcess('refresh')
    await freshProcess('restart')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

for (const [message, state] of [
  ['access_denied', 'denied'],
  ['Device flow timed out', 'expired'],
  ['Upstream error with synthetic-private-detail', 'error'],
]) {
  test('Завершение попытки: ' + state + ', новый код можно запросить отдельно', async () => {
    let rejectAttempt
    let requests = 0
    const runtime = {
      async listCredentials() {
        return []
      },
      async getAuth() {
        return undefined
      },
      async settleCredentialWrites() {},
      async login(_provider, _method, { notify, signal }) {
        requests++
        notify({
          type: 'device_code',
          userCode: 'TEST-' + requests,
          verificationUri: 'https://auth.openai.com/codex/device',
          expiresInSeconds: 120,
        })
        await new Promise((_, reject) => {
          rejectAttempt = reject
          signal.addEventListener('abort', () => reject(new Error('Login cancelled')), {
            once: true,
          })
        })
      },
    }
    const auth = createDeviceAuth({ runtime })
    try {
      assert.equal((await auth.status()).state, 'disconnected')
      await auth.start()
      rejectAttempt(new Error(message))
      for (let i = 0; i < 100 && (await auth.status()).state === 'pending'; i++) await sleep(5)
      const ended = await auth.status()
      assert.deepEqual(ended, { state })
      assert.equal(requests, 1)
      const retry = await auth.start()
      assert.equal(retry.state, 'pending')
      assert.equal(retry.userCode, 'TEST-2')
    } finally {
      await auth.close()
    }
  })
}

test('Истечение выданного кода останавливает опрос; новый код выдаётся по следующему запросу', async () => {
  let clock = Date.now()
  let issued = 0
  let cancelled = 0
  const runtime = {
    async listCredentials() {
      return []
    },
    async settleCredentialWrites() {},
    async login(_provider, _method, { notify, signal }) {
      issued++
      notify({
        type: 'device_code',
        userCode: 'TEST-' + issued,
        verificationUri: 'https://auth.openai.com/codex/device',
        expiresInSeconds: 20,
      })
      await new Promise((_, reject) =>
        signal.addEventListener(
          'abort',
          () => {
            cancelled++
            reject(new Error('Login cancelled'))
          },
          { once: true },
        ),
      )
    },
  }
  const auth = createDeviceAuth({ runtime, now: () => clock })
  try {
    assert.equal((await auth.start()).userCode, 'TEST-1')
    clock += 21000
    assert.deepEqual(await auth.status(), { state: 'expired' })
    await sleep(0)
    assert.equal(cancelled, 1)
    assert.equal(issued, 1)
    assert.deepEqual(await auth.status(), { state: 'expired' })
    assert.equal((await auth.start()).userCode, 'TEST-2')
    assert.equal(issued, 2)
  } finally {
    await auth.close()
  }
})

test('Два запроса обновления ждут отмены старой попытки и получают один новый код', async () => {
  let clock = Date.now()
  let issued = 0
  let active = 0
  const cancellationStarted = Promise.withResolvers()
  const finishCancellation = Promise.withResolvers()
  const runtime = {
    async listCredentials() { return [] },
    async settleCredentialWrites() {},
    async login(_provider, _method, { notify, signal }) {
      const attempt = ++issued
      assert.equal(++active, 1)
      try {
        notify({
          type: 'device_code', userCode: 'CODE-' + attempt,
          verificationUri: 'https://auth.openai.com/codex/device', expiresInSeconds: 30,
        })
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        if (attempt === 1) {
          cancellationStarted.resolve()
          await finishCancellation.promise
        }
        throw new Error('Login cancelled')
      } finally { active-- }
    },
  }
  const auth = createDeviceAuth({runtime, now: () => clock})
  try {
    assert.equal((await auth.start()).userCode, 'CODE-1')
    clock += 31_000
    // Click refresh directly, before any status poll or SDK cancellation completes.
    const first = auth.start()
    await cancellationStarted.promise
    const second = auth.start()
    assert.equal(issued, 1)
    finishCancellation.resolve()
    const [a, b] = await Promise.all([first, second])
    assert.equal(issued, 2)
    assert.equal(a.userCode, 'CODE-2')
    assert.deepEqual(b, a)
    assert.deepEqual(await auth.status(), a)
  } finally {
    finishCancellation.resolve()
    await auth.close()
  }
})
