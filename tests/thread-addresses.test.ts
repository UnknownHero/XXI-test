import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { confirmChat, newChat } from '../src/chat.ts'
import { getDb, remember, transaction } from '../src/engine/db.ts'
import { requireActor } from '../src/features/access/accounts.ts'
import { submitTicketForm } from '../src/features/intake/requests.ts'
import { TicketThread } from '../src/features/tickets/ui/TicketTimeline.tsx'
import { append } from '../src/infrastructure/sqlite/conversations.ts'
import { ticketDetail } from '../src/infrastructure/sqlite/tickets.ts'

const path = process.env.DB_PATH
const author = 'admin_mhc'
const thread = (id: string) =>
  renderToStaticMarkup(
    createElement(TicketThread, {
      t: ticketDetail(author, id),
      actor: requireActor(author),
    }),
  )
const register = () =>
  submitTicketForm(author, { eventId: 'form-key', clinic: 'МХЦ', text: 'Принтер не печатает' })
beforeEach(() => {
  process.env.DB_PATH = ':memory:'
})
afterEach(() => {
  getDb().close()
  if (path === undefined) delete process.env.DB_PATH
  else process.env.DB_PATH = path
})

test('Исходное сообщение формы адресовано системе регистрации, не будущему исполнителю', () => {
  const { id } = register()
  const replay = register()
  const events = replay.history.filter((h) => h.status === 'registered')
  assert.deepEqual(
    events.map((h) => [h.speaker, h.senderId, h.recipient, h.text]),
    [['applicant', author, 'system', replay.originalText]],
  )
  assert.match(thread(id), /Автор заявки · Анна[^<]* → Система<\/strong>/u)
})

test('Подтверждённое резюме помощника — запись регистрации, а не ещё одна реплика автора', () => {
  const chat = newChat(author)
  const summary = 'Диагностика принтера в кабинете 17'
  transaction(() => {
    append(chat.id, 'user', 'Не печатает!', 'turn-1', undefined, undefined, 'agent')
    append(chat.id, 'assistant', 'Проверьте мой черновик.', null, 'agent', undefined, 'applicant')
    getDb().prepare('UPDATE chats SET draft=? WHERE id=?').run(summary, chat.id)
  })
  const { ticketId } = confirmChat(author, chat.id, 'turn-1')
  assert.ok(ticketId)
  const html = thread(ticketId)
  assert.match(html, /Автор заявки · Анна[^<]* → ИИ-помощник<\/strong>/u)
  assert.match(
    html,
    /Зарегистрированный текст заявки<\/strong>[^]*?<p>Диагностика принтера в кабинете 17<\/p>/u,
  )
  assert.equal(html.split(summary).length - 1, 1)
})

test('Старый ответ без адресата не наследует адрес от предыдущего вопроса диспетчера', () => {
  const { id } = register()
  transaction(() => {
    remember(id, 'question_sent', 'Елена запросил(а) уточнение. Какой кабинет?')
    remember(id, 'author_replied', 'Анна ответил(а) на вопрос: Кабинет 17')
    remember(id, 'reanalysis_wait', 'Сведения приняты.')
  })
  const html = thread(id)
  assert.match(
    html,
    /data-history-phase="author_replied"[^]*?<strong>Автор заявки · Анна · Вы<\/strong>/u,
  )
  assert.doesNotMatch(html, /Адресат не указан/u)
})
