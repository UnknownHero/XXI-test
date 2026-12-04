import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { decide, requireActor } from '../src/engine/api.ts'
import { getDb } from '../src/engine/db.ts'
import { append, newChat } from '../src/infrastructure/sqlite/conversations.ts'
import { operations } from '../src/server/handler.server.ts'

test('manual composer hands off a saved transcript once; only dispatch selects the route', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'xxi-composer-'))
  process.env.DB_PATH = join(dir, 'tickets.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const author = 'admin_mhc'
  const chat = newChat(author)
  const target = { kind: 'chat', id: chat.id }
  const payload = {
    requestId: 'handoff',
    revision: 'chat:' + chat.id,
    templateId: null,
    templateVersion: null,
    answers: {},
    text: '   ',
  }
  const submit = (body: object, actor = author) =>
    operations.manualFormSubmit.invoke({ ...target, payload: body }, () => requireActor(actor))
  await assert.rejects(submit(payload), /длину описания/)
  for (const requestedService of ['ИТ', 'Эксплуатация'])
    await assert.rejects(submit({ ...payload, text: 'Затопило кабинет', requestedService }), {
      status: 400,
    })
  assert.equal(getDb().prepare('SELECT count(*) n FROM tickets').get()?.n, 0)
  append(chat.id, 'user', 'Затопило кабинет')
  assert.throws(() => submit({ ...payload, requestedService: 'Уточнение' }))
  for (const actor of ['admin_child', 'dispatcher', 'it'])
    await assert.rejects(submit(payload, actor))
  const first = await submit(payload)
  assert.deepEqual(
    [first.number, first.phase, first.requestedService, first.route, first.suggestion],
    [chat.number, 'manual_review', null, null, null],
  )
  assert.deepEqual(
    first.chatMessages.filter((m) => m.role === 'user').map((m) => m.text),
    ['Затопило кабинет'],
  )
  assert.ok(first.history.every((h) => !h.note.includes('Запрошен отдел')))
  assert.equal(getDb().prepare('SELECT count(*) n FROM delivery_outbox').get()?.n, 0)
  assert.deepEqual(await submit(payload), first)
  assert.deepEqual(await submit({ ...payload, requestedService: null }), first)
  await assert.rejects(submit({ ...payload, requestedService: 'ИТ' }), /другой формы/)
  decide('dispatcher', first.id, 'Эксплуатация', 'Проверено')
  const routed = await submit(payload)
  assert.deepEqual([routed.route, routed.requestedService], ['Эксплуатация', null])
  await assert.rejects(submit({ ...payload, requestId: 'late' }), /уже передан/)
  assert.deepEqual(
    operations.manual.invoke({ chatId: chat.id }, () => requireActor('dispatcher')),
    routed,
  )
  assert.deepEqual(await submit(payload), routed)

  // An old client's exact retry is a read, not a new request to connect a department.
  for (const requestedService of [null, 'ИТ']) {
    const requestId = requestedService ? 'legacy-pref' : 'legacy'
    const text = 'старое описание'
    const oldHash = createHash('sha256')
      .update(
        JSON.stringify([
          target.kind,
          target.id,
          payload.revision,
          null,
          null,
          {},
          text,
          ...(requestedService ? [requestedService] : []),
        ]),
      )
      .digest('hex')
    getDb()
      .prepare('INSERT INTO manual_form_receipts(actor,request_id,hash,ticket_id) VALUES(?,?,?,?)')
      .run(author, requestId, oldHash, first.id)
    const legacy = { ...payload, text, requestId, requestedService }
    assert.deepEqual(await submit(legacy), routed)
    await assert.rejects(submit({ ...legacy, requestedService: 'Эксплуатация' }), /другой формы/)
  }
})
