import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getChat, newChat, say } from '../src/chat.ts'
import { clarify, decide } from '../src/engine/api.ts'
import { getDb } from '../src/engine/db.ts'
import { createTicket, getRequestReceipt, registerRequest } from '../src/features/intake/requests.ts'

const author = 'admin_mhc'
const event = { eventId: 'E01', clinic: 'МХЦ', text: 'Не печатает принтер регистратуры' }
let directory: string
let previousDb: string | undefined

test.beforeEach(() => {
  previousDb = process.env.DB_PATH
  directory = mkdtempSync(join(tmpdir(), 'xxi-intake-'))
  process.env.DB_PATH = join(directory, 'tickets.db')
})

test.afterEach(() => {
  getDb().close()
  if (previousDb === undefined) delete process.env.DB_PATH
  else process.env.DB_PATH = previousDb
  rmSync(directory, { recursive: true, force: true })
})

test('Один ключ у формы и API переживает уточнение исходного текста', () => {
  const submitted = createTicket(author, event.eventId, event.clinic, event.text)
  const db = getDb()
  db.prepare("UPDATE tickets SET status='review', reply=? WHERE id=?").run('В каком отделении?', submitted.id)
  decide('dispatcher', submitted.id, 'Уточнение', 'В каком кабинете?')
  expect(getRequestReceipt(author, submitted.number)).toMatchObject({
    reply: 'В каком отделении?', currentQuestion: 'В каком кабинете?',
  })
  const clarified = clarify(author, submitted.id, 'Кабинет 24')
  expect(clarified.text).toContain('Кабинет 24')

  const repeated = registerRequest(author, event)
  expect(repeated).toMatchObject({
    duplicate: true,
    receipt: { number: submitted.number, registeredAt: submitted.createdAt, phase: 'reanalysis_wait' },
  })
  expect(() => registerRequest(author, { ...event, text: clarified.text })).toThrow(/другого текста/)
  const again = createTicket(author, event.eventId, event.clinic, event.text)
  expect(again.history).toEqual(clarified.history)
  expect(db.prepare('SELECT COUNT(*) AS n FROM tickets').get()?.n).toBe(1)
})

test('Ошибка записи контрольной точки откатывает заявку, историю и квитанцию', () => {
  const db = getDb()
  db.exec(`CREATE TEMP TRIGGER fail_analysis_checkpoint BEFORE INSERT ON ticket_history
    WHEN NEW.status = 'analysis_wait' BEGIN SELECT RAISE(ABORT, 'checkpoint unavailable'); END;`)
  expect(() => registerRequest(author, event)).toThrow('checkpoint unavailable')
  for (const table of ['tickets', 'inbox_entries', 'ticket_history']) {
    expect(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get()?.n).toBe(0)
  }
  db.exec('DROP TRIGGER fail_analysis_checkpoint')
  expect(registerRequest(author, event)).toMatchObject({
    duplicate: false,
    receipt: { number: 'E01', eventId: 'E01', status: 'registered', deliveryStatus: 'pending' },
  })
})

test('Квитанция прежней версии доступна по публичному номеру в пределах роли', () => {
  const db = getDb()
  const legacyId = '93e24c42-a4ef-4adf-9ab1-13e766495b61'
  db.prepare(`INSERT INTO tickets
    (id,eventId,clinic,author,originalText,text,status,route,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,'delivered','ИТ','2026-01-01','2026-01-01')`)
    .run(legacyId, event.eventId, event.clinic, author, event.text, event.text)
  db.prepare('INSERT INTO inbox_entries(ticket_id) VALUES (?)').run(legacyId)
  db.prepare('INSERT INTO delivery_outbox(ticket_id,acknowledged) VALUES(?,1)').run(legacyId)
  const receipt = getRequestReceipt(author, 'E01')
  expect(receipt).toMatchObject({ number: 'E01', phase: 'service_wait', deliveryStatus: 'delivered' })
  expect(getRequestReceipt('dispatcher', 'E01')).toEqual(receipt)
  expect(getRequestReceipt('it', 'E01')).toEqual(receipt)
  expect(() => getRequestReceipt('admin_child', 'E01')).toThrow(/недоступна/)
  expect(() => getRequestReceipt('facilities', 'E01')).toThrow(/недоступна/)
  expect(() => getRequestReceipt(author, 'E001')).toThrow(/недоступна/)
  expect(registerRequest(author, event)).toEqual({ receipt, duplicate: true })
  db.prepare("UPDATE tickets SET status='requested_info',currentQuestion=NULL WHERE id=?").run(legacyId)
  db.prepare("INSERT INTO ticket_history(ticketId,at,status,note) VALUES (?,'2026-01-02','requested_info',?)")
    .run(legacyId, 'Елена запросил(а) уточнение. Какой кабинет?')
  expect(getRequestReceipt(author, 'E01').currentQuestion).toBe('Какой кабинет?')
})

test('Ключ и текст переживают обмен с SQLite без потери символов', async () => {
  const chat = newChat(author)
  for (const invalid of ['до\u0000после', 'до\uD800после', 'до\uDC00после']) {
    expect(() => registerRequest(author, { ...event, eventId: invalid })).toThrow(/недопустимый символ/)
    expect(() => createTicket(author, event.eventId, event.clinic, invalid)).toThrow(/недопустимый символ/)
  }
  await expect(say(author, chat.id, 'Принтер\u0000регистратуры', 'message')).rejects.toThrow(/недопустимый символ/)
  expect(getChat(author, chat.id).messages.filter(message => message.role === 'user')).toHaveLength(0)
  expect(getDb().prepare('SELECT COUNT(*) AS n FROM tickets').get()?.n).toBe(0)
  const unicodeEvent = { ...event, text: 'Принтер 🖨️' }
  const first = registerRequest(author, unicodeEvent)
  expect(registerRequest(author, unicodeEvent)).toEqual({ receipt: first.receipt, duplicate: true })
})
