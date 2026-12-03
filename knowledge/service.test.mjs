import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { createKnowledgeServer } from './server.mjs'

test('Markdown, навигация, публикация ревизий, конкуренция и восстановление после перезапуска', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'clinic-knowledge-'))
  let server, base
  async function start() {
    server = createKnowledgeServer({ dir, key: 'fixture-key' })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = 'http://127.0.0.1:' + server.address().port
  }
  async function stop() {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
  const req = (url, method = 'GET', body) =>
    fetch(base + url, {
      method,
      headers: { 'X-Knowledge-Key': 'fixture-key', 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    })
  const approved = async () => await (await req('/navigation')).json()
  const at = (list, id) => list.find((c) => c.id === id)
  try {
    await start()
    assert.equal((await fetch(base + '/cards')).status, 401)
    const seed = at(await approved(), 'syringes')
    assert.deepEqual(seed.fields, ['К какой дате нужны', 'Вид шприцев', 'Количество'])
    const index = await readFile(join(dir, 'INDEX.md'), 'utf8')
    assert.match(index, /cards\/syringes\.md/)
    await writeFile(
      join(dir, 'INDEX.md'),
      index.replace('(cards/syringes.md)', '(cards/other.txt)'),
    )
    assert.deepEqual(await approved(), [])
    await writeFile(join(dir, 'INDEX.md'), index)
    const data = {
      title: 'Выдача бахил',
      description: 'Пополнение запаса для выдачи.',
      fields: ['Количество', 'К какой дате'],
    }
    const specs=[{label:'Количество',type:'number',min:1,integer:true},{label:'К какой дате',type:'date'}]
    const bad=await req('/cards','POST',{...data,fieldSpecs:[{label:'Количество',type:'select'},specs[1]]})
    assert.equal(bad.status,400)
    assert.match((await bad.json()).error,/Количество/)
    const proposed = await (await req('/cards', 'POST', { ...data, fieldSpecs:specs, source: 'agent' })).json()
    assert.deepEqual(proposed.fieldSpecs,specs)
    assert.equal(proposed.status, 'proposed')
    assert.equal((await approved()).length, 1)
    assert.equal((await req('/cards', 'POST', { ...data, source: 'agent' })).status, 200)
    const path = '/cards/' + proposed.id
    const wins = await Promise.all([
      req(path + '/verify', 'POST', { version: 1 }),
      req(path + '/verify', 'POST', { version: 1 }),
    ])
    assert.deepEqual(wins.map((r) => r.status).sort(), [200, 409])
    assert.equal(at(await approved(), proposed.id).version, 2)
    const changed = await (
      await req(path, 'PATCH', { ...data, fields: ['Вид', 'Количество'], version: 2 })
    ).json()
    assert.deepEqual(changed.fieldSpecs,[{label:'Вид',type:'text'},specs[0]])
    assert.equal(changed.publishedVersion, 2)
    assert.equal(changed.version, 3)
    assert.equal(changed.status, 'proposed')
    await stop()
    await start()
    assert.deepEqual(at(await approved(), proposed.id).fields, data.fields)
    assert.deepEqual(at(await approved(), proposed.id).fieldSpecs,specs)
    assert.match(
      await readFile(join(dir, 'cards', proposed.id + '.md'), 'utf8'),
      /Необходимые сведения/,
    )
    assert.equal((await req(path + '/verify', 'POST', { version: 3 })).status, 200)
    assert.deepEqual(at(await approved(), proposed.id).fields, changed.fields)
    assert.equal((await req(path, 'DELETE', { version: 4 })).status, 200)
    assert.equal((await req('/cards/syringes', 'DELETE', { version: 1 })).status, 200)
    await stop()
    await start()
    assert.deepEqual(await approved(), [])
    assert.equal((await req(path)).status, 404)
  } finally {
    if (server.listening) await stop()
    await rm(dir, { recursive: true, force: true })
  }
})
