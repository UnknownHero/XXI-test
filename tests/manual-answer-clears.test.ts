import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { append, newChat } from '../src/infrastructure/sqlite/conversations.ts'
import { getDb } from '../src/engine/db.ts'
import { manualFormOptions, submitManualForm } from '../src/manual-form.ts'

test('optional clears mask collected values and errors across partial retries; omissions preserve answers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'manual-clear-'))
  process.env.DB_PATH = join(dir, 'tickets.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fieldSpecs = [
    { label: 'Комментарий', type: 'text', required: false },
    { label: 'Выбор', type: 'multiselect', options: ['А'], required: false },
    { label: 'Дата', type: 'date', required: false },
    { label: 'Отдел', type: 'text', required: false },
    { label: 'Кабинет', type: 'text' },
  ]
  const card = {
    id: 'repair',
    version: 1,
    title: 'Ремонт',
    fields: fieldSpecs.map((f) => f.label),
    fieldSpecs,
  }
  const actor = 'admin_mhc'
  const target = { kind: 'chat' as const, id: newChat(actor).id }
  append(target.id, 'user', 'Комментарий: старый\nВыбор: А\nДата: ошибка\nОтдел: ИТ')
  getDb()
    .prepare('INSERT INTO chat_knowledge(chat_id,template) VALUES(?,?)')
    .run(
      target.id,
      JSON.stringify({ ...card, status: 'verified', description: '', missingFields: [] }),
    )
  const { revision } = await manualFormOptions(actor, target)
  const submit = (answers: Record<string, string | string[]>) =>
    submitManualForm(actor, target, {
      requestId: 'repair',
      revision,
      templateId: card.id,
      templateVersion: card.version,
      answers,
      text: '',
    })
  await assert.rejects(submit({}), /Дата/)
  const before = await manualFormOptions(actor, target)
  assert.equal(before.initialAnswers.Комментарий, 'старый')
  assert.equal(before.initialAnswers.Выбор, '["А"]')
  assert.ok(before.initialErrors.Дата)
  await assert.rejects(submit({ Комментарий: ' ', Выбор: [], Дата: '' }), /Кабинет/)
  await assert.rejects(submit({}), /Кабинет/)
  const options = await manualFormOptions(actor, target)
  assert.deepEqual(options.initialAnswers, { Отдел: 'ИТ' })
  assert.deepEqual(options.providedFields, ['Отдел'])
  assert.deepEqual(options.initialErrors, {})
  const ticket = await submit({ Кабинет: '17' })
  const summary = ticket.chatMessages.filter((m) => m.role === 'user').at(-1)!.text
  assert.match(summary, /Отдел — ИТ/)
  assert.match(summary, /Кабинет — 17/)
  assert.doesNotMatch(summary, /Комментарий|Выбор|Дата/)
})
