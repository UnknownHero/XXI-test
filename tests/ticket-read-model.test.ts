import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { getDb } from '../src/infrastructure/sqlite/connection.ts'
import { newChat } from '../src/infrastructure/sqlite/conversations.ts'
import {
  getRequestReceipt,
  registerChatTicket,
  submitTicketForm,
} from '../src/features/intake/requests.ts'
import { listTickets, ticketDetail } from '../src/infrastructure/sqlite/tickets.ts'
import { listInbox } from '../src/engine/inbox.ts'

test('list, thread and public receipt use the same numbered ticket across registration paths', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'xxi-read-model-'))
  const previous = process.env.DB_PATH
  process.env.DB_PATH = join(directory, 'tickets.sqlite')
  t.after(() => {
    if (previous === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = previous
    rmSync(directory, { recursive: true, force: true })
  })

  const author = 'admin_mhc'
  const chat = newChat(author)
  const external = { eventId: 'chat:' + chat.id, clinic: 'МХЦ', text: 'Не печатает принтер' }
  const form = submitTicketForm(author, external)
  const chatDraft = { chatId: chat.id, clinic: 'МХЦ', text: 'Нужны шприцы' }
  const first = registerChatTicket(author, chatDraft)
  assert.equal(first.number, chat.number)
  assert.notEqual(first.id, form.id)
  assert.equal(registerChatTicket(author, chatDraft).duplicate, true)
  assert.equal(submitTicketForm(author, external).id, form.id)

  // Earlier snapshots have no typed fields or extracted answers.
  const template = {
    id: 'legacy',
    title: 'Снабжение',
    description: 'Расходники',
    fields: ['Количество'],
    missingFields: ['Количество'],
    status: 'verified',
  }
  const db = getDb()
  db.prepare('INSERT INTO chat_knowledge(chat_id, template) VALUES (?, ?)').run(
    chat.id,
    JSON.stringify(template),
  )
  db.prepare(
    "UPDATE tickets SET manual=1, dispatcherClaimed=1, status='requested_info', phase='author_wait', currentQuestion=? WHERE id=?",
  ).run('Сколько штук?', first.id)

  const visible = listTickets(author)
  assert.equal(visible.length, 2)
  const detailChat = visible.find((item) => item.id === first.id)
  const { chatId, history, chatMessages, ...card } = ticketDetail(author, first.id)
  assert.equal(chatId, chat.id)
  assert.ok(history.length > 0)
  assert.ok(chatMessages.length > 0)
  assert.deepEqual(detailChat, card)
  assert.equal(card.manual, true)
  assert.equal(card.dispatcherClaimed, true)
  assert.deepEqual(card.template, template)
  const receipt = getRequestReceipt(author, chat.number)
  const inbox = listInbox(author).items.find((item) => item.number === chat.number)!
  assert.deepEqual(
    [receipt.phase, inbox.phase, receipt.currentQuestion],
    [card.phase, card.phase, card.currentQuestion],
  )
  assert.equal(inbox.title, card.title)
  assert.equal(listInbox('admin_child').items.length, 0)
  assert.throws(() => getRequestReceipt('admin_child', chat.number), /недоступна/)

  // Receipts need only registration and routing columns, even if an unrelated form snapshot is damaged.
  db.prepare('UPDATE tickets SET fieldState=? WHERE id=?').run('bad json', first.id)
  assert.deepEqual(getRequestReceipt(author, chat.number), {
    ...receipt,
    decisionVersion: receipt.decisionVersion + 1,
  })
  assert.throws(() => ticketDetail(author, first.id))
})
