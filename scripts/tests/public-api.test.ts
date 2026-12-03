import { strict as assert } from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { localWeb } from './local-web.ts'

test('Публичный HTTP API и управление ключами через CLI', { timeout: 30_000 }, async (t) => {
  const { base, dbPath, keyCommand } = await localWeb(t)
  const requests = base + '/api/v1/requests'
  const mhc = keyCommand('create', 'admin_mhc')
  const child = keyCommand('create', 'admin_child')
  const dispatcher = keyCommand('create', 'dispatcher')
  const event = { eventId: 'E01', clinic: 'МХЦ', text: 'Не печатает принтер регистратуры' }
  const post = (apiKey: string, data: unknown = event) =>
    fetch(requests, {
      method: 'POST',
      headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  const get = (path: string, apiKey: string) =>
    fetch(new URL(path, base), { headers: { 'X-API-Key': apiKey } })

  await t.test(
    'Регистрация при остановленных исполнителе и очереди; повтор сохраняет квитанцию',
    async () => {
      const first = await post(mhc.apiKey)
      assert.equal(first.status, 201)
      const { receipt, duplicate } = await first.json()
      assert.equal(duplicate, false)
      assert.equal(receipt.eventId, event.eventId)
      assert.equal(receipt.status, 'registered')
      assert.equal(receipt.deliveryStatus, 'pending')
      const location = first.headers.get('location')!
      assert.equal(location, '/api/v1/requests/' + receipt.number)
      const again = await post(mhc.apiKey)
      assert.equal(again.status, 200)
      assert.deepEqual(await again.json(), { receipt, duplicate: true })
      assert.equal((await post(mhc.apiKey, { ...event, text: 'Другой текст' })).status, 409)
      const retrieved = await get(location, dispatcher.apiKey)
      assert.equal(retrieved.status, 200)
      assert.deepEqual(await retrieved.json(), { receipt })
      assert.equal((await get(location, child.apiKey)).status, 404)
    },
  )

  await t.test('Область доступа определяется учётной записью ключа', async () => {
    assert.equal((await post(child.apiKey)).status, 403)
    assert.equal((await post(dispatcher.apiKey)).status, 403)
    assert.equal((await post(mhc.apiKey, { ...event, actorId: 'dispatcher' })).status, 400)
    assert.equal((await post('')).status, 401)
    const second = await post(child.apiKey, { ...event, clinic: 'Детская' })
    assert.equal(second.status, 201)
    assert.equal((await get(second.headers.get('location')!, mhc.apiKey)).status, 404)
  })

  await t.test('Невалидный JSON, тип содержимого, размер и методы', async () => {
    const headers = { 'x-api-key': mhc.apiKey, 'content-type': 'application/json' }
    assert.equal((await fetch(requests, { method: 'POST', headers, body: '{' })).status, 400)
    assert.equal(
      (await fetch(requests, { method: 'POST', headers: { 'x-api-key': mhc.apiKey }, body: '{}' }))
        .status,
      415,
    )
    assert.equal((await post(mhc.apiKey, { ...event, text: 'x'.repeat(4001) })).status, 400)
    assert.equal((await post(mhc.apiKey, { ...event, text: 'x'.repeat(32 * 1024) })).status, 413)
    const unsupported = await fetch(requests, { method: 'PUT', headers })
    assert.equal(unsupported.status, 405)
    assert.equal(unsupported.headers.get('allow'), 'GET, POST')
  })

  await t.test('Секрет не сохраняется в БД, отзыв действует сразу', async () => {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const keys = db.prepare('SELECT * FROM integration_api_keys').all()
      assert.equal(keys.length, 3)
      assert.ok(keys.every((row) => /^[a-f0-9]{64}$/.test(String(row.secret_hash))))
      assert.ok(!JSON.stringify(keys).includes(mhc.apiKey))
    } finally {
      db.close()
    }
    assert.equal(keyCommand('revoke', mhc.id).revoked, true)
    assert.equal((await post(mhc.apiKey)).status, 401)
    assert.equal((await post(child.apiKey, { ...event, clinic: 'Детская' })).status, 200)
  })
})
