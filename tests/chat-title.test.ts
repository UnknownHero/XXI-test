import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newChat, getChat, say } from '../src/chat.ts'
import { submitManualForm } from '../src/manual-form.ts'
import { getDb } from '../src/engine/db.ts'
import { setSettings } from '../src/engine/telemetry.ts'
import { chatTitles } from '../src/infrastructure/sqlite/migrations/007-chat-titles.ts'
import { ticketDetail } from '../src/engine/api.ts'

test('AI and manual first turns share a subject; repairing old placeholder titles does not reprocess tickets', async (t) => {
  const saved = {
    DB_PATH: process.env.DB_PATH,
    AGENT_MODE: process.env.AGENT_MODE,
    KNOWLEDGE_URL: process.env.KNOWLEDGE_URL,
  }
  process.env.DB_PATH = ':memory:'
  process.env.AGENT_MODE = 'fixture'
  delete process.env.KNOWLEDGE_URL
  t.after(() => {
    getDb().close()
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
  })
  const author = 'admin_mhc'
  const chat = newChat(author)
  assert.ok(!chat.messages[0].text.includes(chat.clinic))
  const hello = await say(author, chat.id, 'Здравствуйте', 'hello')
  assert.equal(hello.title, 'Новая заявка')
  setSettings({ agentEnabled: false })
  const pending = await say(author, chat.id, 'Не печатает принтер в кабинете 12', 'first')
  assert.equal(pending.title, 'Не печатает принтер в кабинете 12')
  assert.ok(pending.pending)
  setSettings({ agentEnabled: true })
  const draft = await say(author, chat.id, pending.title, 'first')
  assert.equal(draft.title, pending.title)
  assert.ok(draft.draft)
  const manual = newChat(author)
  const body = 'Заказ шприцев\nКоличество — 3'
  const ticket = await submitManualForm(
    author,
    { kind: 'chat', id: manual.id },
    {
      requestId: 'first',
      revision: 'chat:' + manual.id,
      templateId: null,
      templateVersion: null,
      answers: {},
      text: body,
    },
  )
  assert.equal(ticket.title, 'Заказ шприцев')
  assert.equal(getChat(author, manual.id).title, ticket.title)
  const db = getDb()
  db.prepare('UPDATE chats SET title=? WHERE id=?').run('Новая заявка', manual.id)
  chatTitles(db)
  assert.deepEqual(ticketDetail(author, ticket.id), ticket)
  assert.deepEqual(getChat(author, chat.id), draft)
})
