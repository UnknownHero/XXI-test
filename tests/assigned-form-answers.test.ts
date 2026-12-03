import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { before, after, test } from 'node:test'
import { getDb } from '../src/engine/db.ts'
import { createTicket, decide } from '../src/engine/api.ts'
import { getChat, newChat, say } from '../src/chat.ts'
import { setSettings } from '../src/engine/telemetry.ts'
import { hydratedTicketDetail } from '../src/typed-details.ts'
import { takeOverTicket } from '../src/manual.ts'
import { registerChatTicket } from '../src/features/intake/requests.ts'
import { forms } from '../src/infrastructure/sqlite/repositories/forms.ts'
import { manualFormOptions, submitManualForm } from '../src/manual-form.ts'

const dir = mkdtempSync(join(tmpdir(), 'assigned-forms-'))
before(() => {
  process.env.DB_PATH = join(dir, 'tickets.sqlite')
})
after(() => {
  getDb().close()
  rmSync(dir, { recursive: true, force: true })
})
const actor = 'admin_mhc'
const snapshot = {
  id: 'stock',
  title: 'Stock',
  status: 'verified',
  description: '',
  fields: ['Count'],
  fieldSpecs: [{ label: 'Count', type: 'number', integer: true, min: 1 }],
  missingFields: ['Count'],
}
const textOnly = { templateId: null, templateVersion: null, answers: {}, text: 'Need supplies' }

test('no assigned form: ignore old chooser draft and reject published ID; text needs no catalog', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json([{ ...snapshot, version: 1 }]),
  )
  const target = { kind: 'chat' as const, id: newChat(actor).id }
  const revision = 'chat:' + target.id
  getDb()
    .prepare('INSERT INTO manual_form_partial(actor,kind,target,revision,body) VALUES(?,?,?,?,?)')
    .run(
      actor,
      target.kind,
      target.id,
      revision,
      JSON.stringify({ cardId: snapshot.id, version: 1, answers: { Count: '3' }, errors: {} }),
    )
  assert.deepEqual(await manualFormOptions(actor, target), {
    revision,
    form: null,
    initialAnswers: {},
    initialErrors: {},
    providedFields: [],
  })
  const plain = { ...textOnly, revision, requestId: 'offline' }
  await assert.rejects(
    submitManualForm(actor, target, {
      ...plain,
      templateId: snapshot.id,
      templateVersion: 1,
      answers: { Count: 2 },
      text: '',
    }),
    { status: 409 },
  )
  await assert.rejects(submitManualForm(actor, target, { ...plain, answers: { Count: 2 } }), {
    status: 400,
  })
  assert.equal((await submitManualForm(actor, target, plain)).phase, 'manual_review')
  assert.equal(fetch.mock.callCount(), 0)
})

test('AI snapshot with no publication version pins schema, rejects mixed/forged answers, commits once', async () => {
  const target = { kind: 'chat' as const, id: newChat(actor).id }
  const save = (schema: typeof snapshot) =>
    getDb()
      .prepare('INSERT OR REPLACE INTO chat_knowledge(chat_id,template) VALUES(?,?)')
      .run(target.id, JSON.stringify(schema))
  save(snapshot)
  const options = await manualFormOptions(actor, target)
  assert.deepEqual(options.form, {
    id: snapshot.id,
    title: snapshot.title,
    fields: snapshot.fields,
    fieldSpecs: snapshot.fieldSpecs,
    version: null,
  })
  const body = {
    templateId: snapshot.id,
    templateVersion: null,
    revision: options.revision,
    requestId: 'stock',
    answers: { Count: 3 },
    text: '',
  }
  await assert.rejects(manualFormOptions('admin_child', target), { status: 404 })
  await assert.rejects(submitManualForm('dispatcher', target, body), { status: 403 })
  await assert.rejects(submitManualForm(actor, target, { ...body, text: 'extra' }), { status: 400 })
  await assert.rejects(submitManualForm(actor, target, { ...body, templateId: 'other' }), {
    status: 409,
  })
  await assert.rejects(submitManualForm(actor, target, { ...body, templateVersion: 1 }), {
    status: 409,
  })
  save({ ...snapshot, fieldSpecs: [{ ...snapshot.fieldSpecs[0], min: 2 }] })
  await assert.rejects(submitManualForm(actor, target, body), { status: 409 })
  body.revision = (await manualFormOptions(actor, target)).revision
  const [first, retry] = await Promise.all([
    submitManualForm(actor, target, body),
    submitManualForm(actor, target, body),
  ])
  assert.equal(first.id, retry.id)
  assert.equal(retry.chatMessages.filter((m) => m.role === 'user').length, 1)
  assert.deepEqual(first.template?.answers, { Count: '3' })
})

test('dispatcher assignments last one question; plain follow-up cannot expose previous AI or dispatcher form', async () => {
  const ticket = createTicket(actor, 'assigned', 'МХЦ', 'Supplies')
  const target = { kind: 'ticket' as const, id: ticket.id }
  const save = (form: object) =>
    getDb()
      .prepare('UPDATE tickets SET fieldState=? WHERE id=?')
      .run(JSON.stringify(form), ticket.id)
  save(snapshot)
  assert.equal((await manualFormOptions(actor, target)).form?.id, snapshot.id)
  takeOverTicket(actor, ticket.id)
  decide('dispatcher', ticket.id, 'Уточнение', 'How many?')
  assert.equal((await manualFormOptions(actor, target)).form, null)
  save({ ...snapshot, assignedQuestion: forms.questionRevision(ticket.id), version: 7 })
  const options = await manualFormOptions(actor, target)
  assert.equal(options.form?.version, 7)
  const body = {
    requestId: 'answer',
    revision: options.revision,
    templateId: snapshot.id,
    templateVersion: 7,
    answers: { Count: 5 },
    text: '',
  }
  await assert.rejects(submitManualForm('admin_child', target, body))
  const result = await submitManualForm(actor, target, body)
  assert.equal(result.status, 'review')
  assert.equal(result.route, null)
  assert.deepEqual(
    JSON.parse(
      String(
        getDb().prepare('SELECT fieldState FROM tickets WHERE id=?').get(ticket.id)?.fieldState,
      ),
    ).answers,
    { Count: '5' },
  )
  decide('dispatcher', ticket.id, 'Уточнение', 'How many?')
  const next = await manualFormOptions(actor, target)
  assert.equal(next.form, null)
  await assert.rejects(submitManualForm(actor, target, { ...body, requestId: 'stale' }), {
    status: 409,
  })
  await assert.rejects(
    submitManualForm(actor, target, {
      ...textOnly,
      revision: options.revision,
      requestId: 'stale-text',
    }),
    { status: 409 },
  )
  assert.equal((await submitManualForm(actor, target, body)).status, 'requested_info')
  assert.equal(
    (
      await submitManualForm(actor, target, {
        ...textOnly,
        requestId: 'plain',
        revision: next.revision,
      })
    ).status,
    'review',
  )
})

test('author can answer in plain text instead of completing an assigned form', async () => {
  const target = { kind: 'chat' as const, id: newChat(actor).id }
  getDb()
    .prepare('INSERT INTO chat_knowledge(chat_id,template) VALUES(?,?)')
    .run(target.id, JSON.stringify(snapshot))
  const { revision } = await manualFormOptions(actor, target)
  const result = await submitManualForm(actor, target, {
    ...textOnly,
    revision,
    requestId: 'text-instead',
  })
  assert.deepEqual(
    result.chatMessages.filter((m) => m.role === 'user').map((m) => m.text),
    [textOnly.text],
  )
  assert.deepEqual(result.template?.missingFields, ['Count'])
})

function automatic(event: string, text = 'Stock', chatId?: string) {
  const { id } = chatId
    ? registerChatTicket(actor, { chatId, clinic: 'МХЦ', text })
    : createTicket(actor, event, 'МХЦ', text)
  const db = getDb()
  db.prepare(
    "UPDATE tickets SET status='requested_info',currentQuestion='How many?' WHERE id=?",
  ).run(id)
  db.prepare(
    "INSERT INTO dispatch_decisions(ticket_id,decided_at,decided_by,selected,note) VALUES(?,?,'auto','Уточнение','How many?')",
  ).run(id, new Date().toISOString())
  db.prepare(
    "INSERT INTO ticket_history(ticketId,at,status,note) VALUES(?,?,'requested_info','How many?')",
  ).run(id, new Date().toISOString())
  return { kind: 'ticket' as const, id }
}

test('legacy automatic form is read-only, scoped, typed, and bound to the fetched schema and decision', async (t) => {
  const url = process.env.KNOWLEDGE_URL
  process.env.KNOWLEDGE_URL = 'http://knowledge.invalid'
  t.after(() => {
    if (url === undefined) delete process.env.KNOWLEDGE_URL
    else process.env.KNOWLEDGE_URL = url
  })
  const db = getDb()
  let min = 1,
    offline = false
  let race = () => {}
  const transactions: boolean[] = []
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    transactions.push(db.isTransaction)
    race()
    if (offline) throw new Error('offline')
    return Response.json([
      { ...snapshot, fieldSpecs: [{ ...snapshot.fieldSpecs[0], min }] },
      { ...snapshot, id: 'secret', title: 'Unrelated' },
    ])
  })
  const target = automatic('legacy-typed')
  const payload = {
    requestId: 'legacy-submit',
    revision: '',
    templateId: snapshot.id,
    templateVersion: null,
    answers: { Count: '3' },
    text: '',
  }
  for (const other of ['dispatcher', 'admin_child']) {
    await assert.rejects(manualFormOptions(other, target))
    await assert.rejects(submitManualForm(other, target, payload))
  }
  assert.equal(fetch.mock.callCount(), 0)
  const writes = () => db.prepare('SELECT total_changes() AS n').get()?.n
  const before = writes()
  const options = await manualFormOptions(actor, target)
  payload.revision = options.revision
  assert.ok(
    payload.revision.startsWith('requested_info:' + forms.questionRevision(target.id) + ':'),
  )
  assert.equal(options.form?.id, snapshot.id)
  assert.deepEqual(
    options.form?.fieldSpecs,
    (await hydratedTicketDetail(actor, target.id)).template?.fieldSpecs,
  )
  assert.equal(writes(), before)
  await assert.rejects(submitManualForm(actor, target, { ...payload, templateId: 'secret' }), {
    status: 409,
  })
  await assert.rejects(
    submitManualForm(actor, target, { ...payload, answers: { Count: 'arbitrary text' } }),
    { status: 400 },
  )
  assert.ok((await manualFormOptions(actor, target)).initialErrors.Count)
  min = 2
  await assert.rejects(submitManualForm(actor, target, payload), { status: 409 })
  const fresh = await manualFormOptions(actor, target)
  assert.deepEqual(fresh.initialErrors, {})
  payload.revision = fresh.revision
  const done = await submitManualForm(actor, target, payload)
  const n = fetch.mock.callCount()
  assert.equal((await submitManualForm(actor, target, payload)).id, done.id)
  assert.equal(fetch.mock.callCount(), n)

  const raced = automatic('legacy-race')
  const { revision } = await manualFormOptions(actor, raced)
  race = () => {
    db.prepare('UPDATE tickets SET decisionVersion=decisionVersion+1 WHERE id=?').run(raced.id)
  }
  await assert.rejects(
    submitManualForm(actor, raced, { ...payload, revision, requestId: 'raced' }),
    { status: 409 },
  )
  race = () => {}
  assert.equal(
    (await manualFormOptions(actor, automatic('legacy-generic', 'Help please'))).form,
    null,
  )
  // A weak pre-fieldState chat snapshot must not turn a numeric answer into
  // free text when the stronger matched publication becomes unavailable.
  const chat = newChat(actor)
  db.prepare('INSERT INTO chat_knowledge(chat_id,template) VALUES(?,?)').run(
    chat.id,
    JSON.stringify({ ...snapshot, fieldSpecs: undefined }),
  )
  const plain = automatic('legacy-offline', 'Help please', chat.id)
  const offered = await manualFormOptions(actor, plain)
  assert.equal(offered.form?.fieldSpecs?.[0]?.type, 'number')
  offline = true
  assert.equal((await manualFormOptions(actor, plain)).form, null)
  await assert.rejects(
    submitManualForm(actor, plain, {
      ...payload,
      requestId: 'offline-form',
      revision: offered.revision,
    }),
    { status: 409 },
  )
  const reads = fetch.mock.callCount()
  await submitManualForm(actor, plain, {
    ...textOnly,
    requestId: 'offline-text',
    revision: offered.revision,
  })
  const stored = automatic('stored-auto')
  db.prepare('UPDATE tickets SET fieldState=? WHERE id=?').run(JSON.stringify(snapshot), stored.id)
  assert.equal((await manualFormOptions(actor, stored)).form?.id, snapshot.id)
  assert.equal(fetch.mock.callCount(), reads)
  assert.ok(transactions.every((active) => !active))
})

test('stored long proposal reconciles only the exact keyed say and original schema', async () => {
  setSettings({ agentEnabled: false, agentPausedUntil: Date.now() + 60000 })
  const target = { kind: 'chat' as const, id: newChat(actor).id }
  const title = 'A'.repeat(100)
  const template = { ...snapshot, id: 'proposal:' + title, title }
  const save = (min: number) =>
    getDb()
      .prepare('INSERT OR REPLACE INTO chat_knowledge(chat_id,template) VALUES(?,?)')
      .run(
        target.id,
        JSON.stringify({ ...template, fieldSpecs: [{ ...snapshot.fieldSpecs[0], min }] }),
      )
  save(1)
  const { revision } = await manualFormOptions(actor, target)
  const key = ' uncertain '
  const body = title + '\nCount — 3'
  await say(actor, target.id, body, key)
  const p = {
    requestId: 'long',
    templateId: template.id,
    templateVersion: null,
    revision,
    answers: { Count: 3 },
    text: '',
    previousMessageId: key,
  }
  for (const extra of [
    { templateId: template.id.slice(0, -1) },
    { answers: { Count: 4 } },
    { previousMessageId: key.trim() },
  ])
    await assert.rejects(submitManualForm(actor, target, { ...p, ...extra }), { status: 409 })
  await assert.rejects(submitManualForm(actor, target, { ...p, text: body }), { status: 400 })
  save(2)
  await assert.rejects(submitManualForm(actor, target, p), { status: 409 })
  save(1)
  const done = await submitManualForm(actor, target, p)
  assert.deepEqual(done.template?.answers, { Count: '3' })
  assert.deepEqual(
    getChat(actor, target.id)
      .messages.filter((m) => m.role === 'user')
      .map((m) => [m.messageId, m.text]),
    [[key, body]],
  )
})

test('deployed mixed receipt still replays exactly, but never authorizes a fresh mixed submission', async () => {
  const ticket = createTicket(actor, 'old', 'МХЦ', 'Old form')
  const target = { kind: 'ticket' as const, id: ticket.id }
  const body = {
    revision: 'registered:0',
    templateId: 'old',
    templateVersion: 1,
    answers: { Count: '2' },
    text: 'extra',
    requestId: 'old-key',
  }
  const hash = createHash('sha256')
    .update(
      JSON.stringify(['ticket', ticket.id, 'registered:0', 'old', 1, { Count: '2' }, 'extra']),
    )
    .digest('hex')
  getDb()
    .prepare('INSERT INTO manual_form_receipts(actor,request_id,hash,ticket_id) VALUES(?,?,?,?)')
    .run(actor, body.requestId, hash, ticket.id)
  assert.equal((await submitManualForm(actor, target, body)).id, ticket.id)
  await assert.rejects(submitManualForm(actor, target, { ...body, text: 'changed' }), {
    status: 409,
  })
  await assert.rejects(submitManualForm(actor, target, { ...body, requestId: 'fresh' }), {
    status: 400,
  })
})
