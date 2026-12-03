// Runs in a fresh Node process. The real Pi SDK sees a synthetic OAuth provider
// and a temporary auth.json path supplied by the test. No network is allowed.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const [directory, scenario] = process.argv.slice(2)
assert.ok(directory && process.env.PI_CODING_AGENT_DIR === directory)
const authPath = join(directory, 'auth.json')
const calls = []
let approve
const approved = new Promise((resolve) => {
  approve = resolve
})
const jwt = (suffix) => {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return [
    part({ alg: 'test' }),
    part({
      'https://api.openai.com/auth': { chatgpt_account_id: 'test-account' },
      generation: suffix,
    }),
    'test',
  ].join('.')
}
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input)
  assert.equal(url.origin, 'https://auth.openai.com')
  assert.equal(init?.method, 'POST')
  const respond = (data) => Response.json(data)
  if (url.pathname === '/api/accounts/deviceauth/usercode') {
    assert.equal(scenario, 'login')
    calls.push('device')
    return respond({ device_auth_id: 'synthetic-challenge', user_code: 'TEST-CODE', interval: 1 })
  }
  if (url.pathname === '/api/accounts/deviceauth/token') {
    assert.equal(scenario, 'login')
    calls.push('poll')
    const body = JSON.parse(init.body)
    assert.equal(body.device_auth_id, 'synthetic-challenge')
    assert.equal(body.user_code, 'TEST-CODE')
    await approved
    return respond({ authorization_code: 'test-approval', code_verifier: 'test-verifier' })
  }
  assert.equal(url.pathname, '/oauth/token')
  const body = new URLSearchParams(init.body)
  const grant = body.get('grant_type')
  calls.push(grant)
  if (scenario === 'login') {
    assert.equal(grant, 'authorization_code')
    assert.equal(body.get('code'), 'test-approval')
    assert.equal(body.get('code_verifier'), 'test-verifier')
  } else {
    assert.equal(scenario, 'refresh')
    assert.equal(grant, 'refresh_token')
    assert.equal(body.get('refresh_token'), 'synthetic-refresh-login')
  }
  return respond({
    access_token: jwt(scenario),
    refresh_token: 'synthetic-refresh-' + scenario,
    expires_in: 3600,
  })
}

const { ModelRuntime } = await import('@earendil-works/pi-coding-agent')
const { createDeviceAuth } = await import('./device-auth.mjs')
const runtime = await ModelRuntime.create({
  authPath,
  modelsPath: null,
  allowModelNetwork: false,
  refreshOnCreate: false,
})
const controller = createDeviceAuth({ runtime })
try {
  if (scenario === 'login') {
    assert.deepEqual(await controller.status(), { state: 'disconnected' })
    assert.deepEqual(calls, [])
    const [first, second] = await Promise.all([controller.start(), controller.start()])
    for (const result of [first, second]) {
      assert.equal(result.state, 'pending')
      assert.equal(result.userCode, 'TEST-CODE')
      assert.equal(result.verificationUrl, 'https://auth.openai.com/codex/device')
      assert.ok(Date.parse(result.expiresAt) > Date.now())
    }
    assert.equal(calls.filter((call) => call === 'device').length, 1)
    approve()
    let state
    for (let i = 0; i < 200; i++) {
      state = await controller.status()
      if (state.state !== 'pending') break
      await sleep(20)
    }
    assert.deepEqual(state, { state: 'connected' })
    assert.deepEqual(calls, ['device', 'poll', 'authorization_code'])
  }
  assert.equal(await controller.ready(), true)
  assert.deepEqual(await controller.status(), { state: 'connected' })
  await runtime.settleCredentialWrites()
  if (scenario === 'refresh') {
    assert.deepEqual(calls, ['refresh_token'])
    const record = JSON.parse(await readFile(authPath, 'utf8'))['openai-codex']
    assert.equal(record.refresh, 'synthetic-refresh-refresh')
    assert.ok(record.expires > Date.now())
  }
  if (scenario === 'restart') assert.deepEqual(calls, [])
  process.stdout.write('ok\n')
} finally {
  approve()
  await controller.close()
}
