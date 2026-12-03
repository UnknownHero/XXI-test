import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apiJson } from '../api-json.ts'
import { guestOutput, imageBlobs, releaseCompose, standImages } from '../ops/release-json.ts'

const targets = ['application', 'agent', 'knowledge'],
  tags = targets.map((t, i) => `xxi-stand/${t}:${String(i).repeat(64)}`)
test('CLI: обязательные поля, версия 0, экранирование вопроса и отказ при ошибке ввода', async () => {
  const run = (args: string[], input: unknown = null) => apiJson(args, async () => input)
  assert.equal(await run(['number'], { receipt: { number: 'E07' } }), 'E07')
  assert.equal(await run(['version'], { receipt: { decisionVersion: 0 } }), '0')
  const note = 'Где «принтер»?\nКабинет "24"?'
  assert.deepEqual(JSON.parse(await run(['decision', '0', 'Уточнение', note])), {
    expectedVersion: 0,
    route: 'Уточнение',
    note,
  })
  assert.deepEqual(JSON.parse(await run(['clarification', '3', 'Ответ'])), {
    expectedVersion: 3,
    text: 'Ответ',
  })
  for (const args of [
    ['number'],
    ['key'],
    ['key-id'],
    ['version'],
    ['decision', '1.5', 'ИТ', ''],
    ['decision', '0', 'Уточнение', '  '],
    ['clarification', '-1', 'Ответ'],
    ['show', 'extra'],
  ])
    await assert.rejects(run(args, {}))
})
test('Compose: выпустить только проверенные теги и отклонить лишний опубликованный порт', () => {
  const port = { host_ip: '127.0.0.1', published: '4173', target: 3000, protocol: 'tcp' }
  const input = {
    name: 'xxi',
    services: {
      web: { build: { target: 'application' }, ports: [port] },
      agent: { build: { target: 'agent' } },
      knowledge: { build: { target: 'knowledge' } },
      checks: { build: { target: 'checks' } },
    },
  }
  const result = releaseCompose(input, tags)
  assert.deepEqual(standImages(result), [...tags].sort())
  assert.ok(!('checks' in result.services))
  assert.ok(!('build' in result.services.web))
  assert.equal(result.services.web.pull_policy, 'never')
  assert.throws(() => releaseCompose(input, ['latest', ...tags.slice(1)]))
  assert.throws(() =>
    releaseCompose({ ...input, services: { bad: { build: { target: 'unknown' } } } }, tags),
  )
  for (const overrides of [
    { agent: { ...result.services.agent, ports: [port] } },
    { web: { ...result.services.web, ports: [{ ...port, host_ip: '0.0.0.0' }] } },
    { web: { ...result.services.web, ports: [{ ...port, published: ['4173'] }] } },
    { web: { ...result.services.web, image: 'xxi-stand/application:latest' } },
  ])
    assert.throws(() => standImages({ ...result, services: { ...result.services, ...overrides } }))
})
test('OCI: рекурсивно собрать только достижимые дескрипторы, config и уникальные слои', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'clinic-oci-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'blobs', 'sha256'), { recursive: true })
  const refs = ['a', 'b', 'c', 'd'].map((s) => ({ digest: 'sha256:' + s.repeat(64) }))
  const blob = (i: number) => 'blobs/sha256/' + refs[i].digest.slice(7)
  const put = (name: string, value: unknown) =>
    writeFileSync(join(dir, name), JSON.stringify(value))
  put('index.json', {
    schemaVersion: 2,
    manifests: [{ ...refs[0], annotations: { 'io.containerd.image.name': 'local:test' } }],
  })
  put(blob(0), { manifests: [refs[1], refs[1]] })
  put(blob(1), { config: refs[2], layers: [refs[3], refs[3]] })
  assert.deepEqual(
    imageBlobs(dir),
    refs.map((_, i) => blob(i)),
  )
  put(blob(1), { config: refs[2], layers: [{ digest: 'sha256:../not-a-blob' }] })
  assert.throws(() => imageBlobs(dir), /digest/)
  put('index.json', { schemaVersion: 2, manifests: refs })
  assert.throws(() => imageBlobs(dir), /annotations/)
})
test('Результат VM не принимается без подтверждения завершения команды', () => {
  assert.equal(guestOutput({ exited: 1, exitcode: 0, 'out-data': 'ok' }, true), 'ok')
  assert.equal(guestOutput({ exited: 1, exitcode: 0 }, true), '')
  assert.equal(guestOutput({ exitcode: 0, 'out-data': 'host' }, false), 'host')
  assert.throws(() => guestOutput({ exitcode: 0 }, false))
  for (const reply of [
    { exited: 0, exitcode: 0 },
    { exited: 1, exitcode: 1 },
    { exited: 1, exitcode: '0' },
  ])
    assert.throws(() => guestOutput(reply, true))
})
