import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createKnowledgeServer } from './server.mjs'
import { newChat, say, getChat } from '../src/chat.ts'
import { createTicket, decide, ticketDetail } from '../src/engine/api.ts'
import { setSettings } from '../src/engine/telemetry.ts'
import { getDb } from '../src/engine/db.ts'
import { manualFormOptions, submitManualForm, type FormTarget } from '../src/manual-form.ts'
import { takeOverChat } from '../src/manual.ts'
import { createKnowledge, verifyKnowledge, updateKnowledge } from '../src/knowledge-client.ts'

test('Ручные формы по зарегистрированной заявке, вопросу автора и диалогу сохраняют номер и однократное действие без Pi', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'clinic-forms-'))
  process.env.DB_PATH = join(dir, 't.sqlite')
  process.env.AGENT_MODE = 'pi'
  process.env.AGENT_URL = 'http://127.0.0.1:1'
  process.env.KNOWLEDGE_KEY = 'test-form'
  const server = createKnowledgeServer({ dir: join(dir, 'knowledge'), key: 'test-form' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  process.env.KNOWLEDGE_URL = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const me = 'admin_mhc'
  try {
    setSettings({ agentEnabled: false })
    const t = createTicket(me, 'syringes-needed', 'МХЦ', 'Нужны шприцы')
    const ref: FormTarget = { kind: 'ticket', id: t.id }
    const options = await manualFormOptions(me, ref)
    assert.equal(options.preferredTemplateId, 'syringes')
    await assert.rejects(manualFormOptions('admin_child', ref))
    await assert.rejects(manualFormOptions('it', ref))
    const payload = {
      requestId: 'registered',
      revision: options.revision,
      templateId: 'syringes',
      templateVersion: 1,
      answers: { 'К какой дате нужны': '12 декабря', 'Вид шприцев': '5 мл', Количество: '80 штук' },
      text: 'Для процедурной',
    }
    await assert.rejects(submitManualForm('admin_child', ref, payload))
    await assert.rejects(
      submitManualForm(me, ref, { ...payload, answers: { Количество: '80' } }),
      /Заполните поле/,
    )
    await assert.rejects(
      submitManualForm(me, ref, {
        ...payload,
        answers: {
          'Вид шприцев': '5 мл',
          'К какой дате нужны': '31.02.2027',
          Количество: -1,
        },
      }),
      /дату/,
    )
    const partial = await manualFormOptions(me, ref)
    assert.deepEqual({ ...partial.initialAnswers }, { 'Вид шприцев': '5 мл' })
    assert.match(partial.initialErrors['Количество'], /Минимальное/)
    assert.equal(
      getDb().prepare('SELECT status FROM tickets WHERE id=?').get(t.id)?.status,
      'registered',
    )
    const correction = {
      ...payload,
      answers: { 'К какой дате нужны': '12 декабря', Количество: '80 штук' },
    }
    const [one, two] = await Promise.all([
      submitManualForm(me, ref, correction),
      submitManualForm(me, ref, correction),
    ])
    assert.equal(one.number, t.number)
    assert.equal(two.id, t.id)
    assert.equal(one.phase, 'manual_review')
    assert.match(one.text, /Вид шприцев — 5 мл/u)
    assert.match(one.text, /Нужны шприцы[\s\S]*Количество — 80/u)
    assert.equal(
      one.history.filter((h) => h.speaker === 'applicant' && h.text?.includes('Количество — 80'))
        .length,
      1,
    )
    assert.ok(!one.history.some((h) => h.status === 'analysis_started'))
    await assert.rejects(
      submitManualForm(me, ref, { ...payload, text: 'Коллизия' }),
      /другой формы/,
    )
    await assert.rejects(submitManualForm(me, ref, { ...payload, requestId: 'another' }))
    assert.equal(ticketDetail(me, t.id).history.length, one.history.length)
    const chat = newChat(me)
    await say(me, chat.id, 'Раньше написал про склад. Нужны шприцы 2.5 мл.', 'queued')
    const own: FormTarget = { kind: 'chat', id: chat.id }
    const ready = await manualFormOptions(me, own)
    assert.equal(ready.initialAnswers['Вид шприцев'], '2.5 мл')
    assert.equal(ready.initialAnswers['К какой дате нужны'], undefined)
    const draft = createKnowledge({
      title: 'Передача одежды',
      description: 'Передача одежды в стирку.',
      fields: ['Количество'],
    })
    const proposed = await draft
    assert.ok(!ready.cards.some((c) => c.id === proposed.id))
    const v = await verifyKnowledge(proposed.id, proposed.version)
    await updateKnowledge(
      v.id,
      { title: v.title, description: v.description, fields: ['Вес'] },
      v.version,
    )
    const current = await manualFormOptions(me, own)
    assert.deepEqual(current.cards.find((c) => c.id === v.id)?.fields, ['Количество'])
    const submitted = {
      requestId: 'chat-handwritten',
      revision: ready.revision,
      templateId: v.id,
      templateVersion: v.version,
      answers: { Количество: '3' },
      text: 'Текст сохранён',
    }
    const fromChat = await submitManualForm(me, own, submitted)
    assert.equal(fromChat.id, chat.number)
    assert.equal(fromChat.phase, 'manual_review')
    assert.match(fromChat.text, /Раньше написал про склад\.[\s\S]*Текст сохранён/u)
    assert.equal(fromChat.chatMessages.filter((m) => m.role === 'user').length, 2)
    assert.equal(getChat(me, chat.id).pending, null)
    assert.equal((await submitManualForm(me, own, submitted)).id, fromChat.id)
    decide('dispatcher', t.id, 'Уточнение', 'В каком кабинете нужны расходники?')
    const question = await manualFormOptions(me, ref)
    const general = {
      requestId: 'answer',
      revision: question.revision,
      templateId: null,
      templateVersion: null,
      answers: {},
      text: 'Кабинет 9.',
    }
    const answer = await submitManualForm(me, ref, general)
    assert.equal(answer.id, t.id)
    assert.equal(answer.status, 'review')
    assert.equal(answer.manual, true)
    assert.equal(
      answer.history.filter((h) => h.speaker === 'applicant' && h.text === 'Кабинет 9.').length,
      1,
    )
    assert.equal((await submitManualForm(me, ref, general)).history.length, answer.history.length)
    decide('dispatcher', t.id, 'Уточнение', 'Какой этаж?')
    await assert.rejects(
      submitManualForm(me, ref, { ...general, requestId: 'stale' }),
      /изменилось/,
    )
    process.env.KNOWLEDGE_URL = 'http://127.0.0.1:1'
    const down = await manualFormOptions(me, ref)
    assert.ok(down.catalogError)
    const last = await submitManualForm(me, ref, {
      ...general,
      requestId: 'offline',
      revision: down.revision,
      text: 'Второй.',
    })
    assert.equal(last.id, t.id)
    const tables = getDb()
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_calls'")
      .get()
    if (tables) assert.equal(getDb().prepare('SELECT count(*) AS n FROM agent_calls').get()?.n, 0)
    assert.equal(getDb().prepare('SELECT count(*) AS n FROM tickets').get()?.n, 2)

    // Dispatcher claims and routes while the applicant is loading a template for submission.
    process.env.KNOWLEDGE_URL = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const raced = newChat(me)
    await say(me, raced.id, 'Уже сохранено', 'saved')
    const stale = submitManualForm(
      me,
      { kind: 'chat', id: raced.id },
      {
        ...submitted,
        requestId: 'race',
        revision: 'chat:' + raced.id,
        requestedService: 'ИТ',
      },
    )
    const claimed = takeOverChat('dispatcher', raced.id)
    decide('dispatcher', claimed.id, 'Эксплуатация', 'Проверено')
    const routed = ticketDetail(me, claimed.id)
    assert.equal(routed.requestedService, null)
    await assert.rejects(stale, /уже передан/)
    assert.deepEqual(ticketDetail(me, claimed.id), routed)
  } finally {
    const stopped = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await stopped
    getDb().close()
    await rm(dir, { recursive: true, force: true })
  }
})
