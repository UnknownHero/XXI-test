import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localWeb } from '../scripts/tests/local-web.ts'

test(
  'HTTP: пять независимых областей доступа на запись, список, страницы и чтение по номеру',
  { timeout: 30000 },
  async (t) => {
    const { keyCommand, base } = await localWeb(t)
    const api = base + '/api/v1/requests'
    const clinics = [
      ['admin_mhc', 'МХЦ'],
      ['admin_child', 'Детская'],
      ['admin_rehab', 'Реабилитация'],
      ['admin_dental', 'Стоматология'],
      ['admin_diag', 'Диагностика'],
    ]
    const dispatcher = keyCommand('create', 'dispatcher').apiKey
    const all = []
    for (const [account, clinic] of clinics) {
      const key = keyCommand('create', account).apiKey
      const post = (clinic: string) =>
        fetch(api, {
          method: 'POST',
          headers: { 'x-api-key': key, 'content-type': 'application/json' },
          body: JSON.stringify({ clinic, eventId: 'same-event', text: 'Учебный пример' }),
        })
      assert.equal((await post(clinic === 'МХЦ' ? 'Детская' : 'МХЦ')).status, 403)
      const saved = await post(clinic)
      assert.equal(saved.status, 201)
      all.push({ clinic, key, number: (await saved.json()).receipt.number })
    }
    const get = (path: string, key: string) => fetch(api + path, { headers: { 'x-api-key': key } })
    for (const account of all) {
      const list = await (await get('?limit=1', account.key)).json()
      assert.deepEqual(
        list.receipts.map((r: { number: string }) => r.number),
        [account.number],
      )
      assert.equal(list.next, null)
      for (const other of all)
        assert.equal(
          (await get('/' + other.number, account.key)).status,
          account === other ? 200 : 404,
        )
    }
    let next = '',
      observed: string[] = []
    do {
      const r = await get('?limit=2' + (next ? '&before=' + next : ''), dispatcher)
      assert.equal(r.status, 200)
      const page = await r.json()
      observed.push(...page.receipts.map((r: { clinic: string }) => r.clinic))
      next = page.next
    } while (next)
    assert.deepEqual(observed, clinics.map((c) => c[1]).reverse())
    assert.equal((await get('?limit=0', dispatcher)).status, 400)
    assert.equal((await get('?before=E00001', dispatcher)).status, 400)
    t.diagnostic(
      'Одинаковый eventId в пяти клиниках → пять квитанций; 20 из 20 чужих номеров → 404; диспетчер читает все пять через страницы.',
    )
  },
)
