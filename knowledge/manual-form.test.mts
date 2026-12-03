import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createKnowledgeServer } from './server.mjs'
import { newChat, say, getChat } from '../src/chat.ts'
import { createTicket, decide, requireActor, ticketDetail } from '../src/engine/api.ts'
import { setSettings } from '../src/engine/telemetry.ts'
import { getDb } from '../src/engine/db.ts'
import { manualFormOptions, submitManualForm, type FormTarget } from '../src/manual-form.ts'
import { takeOverChat, takeOverTicket } from '../src/manual.ts'
import { operations } from '../src/server/handler.server.ts'
import { getKnowledge, verifyKnowledge, updateKnowledge } from '../src/knowledge-client.ts'

const me = 'admin_mhc'
const dispatcher = () => requireActor('dispatcher')
const plain = (revision: string, requestId: string, text: string) => ({
  revision,
  requestId,
  text,
  templateId: null,
  templateVersion: null,
  answers: {},
})

test('Ручные ответы по заданной форме и текстом работают под прежним номером без Pi', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'clinic-forms-'))
  process.env.DB_PATH = join(dir, 't.sqlite')
  process.env.AGENT_MODE = 'pi'
  process.env.AGENT_URL = 'http://127.0.0.1:1'
  process.env.KNOWLEDGE_KEY = 'test-form'
  const server = createKnowledgeServer({ dir: join(dir, 'knowledge'), key: 'test-form' })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  process.env.KNOWLEDGE_URL = url
  t.after(async () => {
    const stopped = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await stopped
    getDb().close()
    await rm(dir, { recursive: true, force: true })
  })
  setSettings({ agentEnabled: false })

  await t.test(
    'Описание не даёт автору доступа к шаблону; он может передать свой текст',
    async () => {
      const ticket = createTicket(me, 'new-order', 'МХЦ', 'Нужны шприцы')
      const ref: FormTarget = { kind: 'ticket', id: ticket.id }
      const options = await manualFormOptions(me, ref)
      assert.equal(options.form, null)
      assert.ok(!('cards' in options))
      await assert.rejects(manualFormOptions('admin_child', ref))
      await assert.rejects(manualFormOptions('it', ref))
      const payload = plain(options.revision, 'amend', 'Для процедурной')
      await assert.rejects(submitManualForm('admin_child', ref, payload))
      await assert.rejects(
        submitManualForm(me, ref, {
          ...payload,
          text: '',
          templateId: 'syringes',
          templateVersion: 1,
          answers: { 'Вид шприцев': '5 мл', Количество: '20', 'К какой дате нужны': '2030-12-12' },
        }),
      )
      const [one, two] = await Promise.all([
        submitManualForm(me, ref, payload),
        submitManualForm(me, ref, payload),
      ])
      assert.equal(two.id, one.id)
      assert.equal(one.number, ticket.number)
      assert.equal(one.phase, 'manual_review')
      assert.match(one.text, /Нужны шприцы[\s\S]*Для процедурной/u)
      assert.equal(
        one.history.filter((h) => h.speaker === 'applicant' && h.text === payload.text).length,
        1,
      )
      assert.ok(!one.history.some((h) => h.status === 'analysis_started'))
    },
  )

  await t.test(
    'Снимок опубликованной формы переживает перепубликацию, недоступность каталога и потерю ответа',
    async () => {
      const ticket = takeOverTicket(
        'dispatcher',
        createTicket(me, 'fixed-order', 'МХЦ', 'Нужны расходники').id,
      )
      const ref: FormTarget = { kind: 'ticket', id: ticket.id }
      const seed = await getKnowledge('syringes')
      await operations.askWithForm.invoke(
        {
          id: ticket.id,
          expectedVersion: ticket.decisionVersion,
          templateId: seed.id,
          templateVersion: seed.version,
        },
        dispatcher,
      )
      const edit = await updateKnowledge(
        seed.id,
        {
          title: seed.title,
          description: seed.description,
          fields: ['Другое поле'],
        },
        seed.version,
      )
      const republished = await verifyKnowledge(seed.id, edit.version)
      process.env.KNOWLEDGE_URL = 'http://127.0.0.1:1'
      try {
        const opts = await manualFormOptions(me, ref)
        assert.deepEqual(opts.form?.fields, seed.fields)
        assert.equal(opts.form?.version, seed.version)
        const payload = {
          requestId: 'typed',
          revision: opts.revision,
          templateId: seed.id,
          templateVersion: seed.version,
          answers: { 'К какой дате нужны': '2030-12-12', Количество: '80' },
          text: '',
        }
        await assert.rejects(
          submitManualForm(me, ref, { ...payload, templateVersion: republished.version }),
        )
        await assert.rejects(submitManualForm(me, ref, payload), /Заполните поле/)
        await assert.rejects(
          submitManualForm(me, ref, {
            ...payload,
            answers: { 'Вид шприцев': '5 мл', 'К какой дате нужны': '31.02.2030', Количество: -1 },
          }),
          /дату/,
        )
        const partial = await manualFormOptions(me, ref)
        assert.deepEqual({ ...partial.initialAnswers }, { 'Вид шприцев': '5 мл' })
        assert.match(partial.initialErrors['Количество'], /Минимальное/)
        assert.equal(ticketDetail(me, ticket.id).status, 'requested_info')
        const [one, two] = await Promise.all([
          submitManualForm(me, ref, payload),
          submitManualForm(me, ref, payload),
        ])
        assert.equal(one.number, ticket.number)
        assert.equal(two.id, ticket.id)
        assert.equal(one.phase, 'manual_review')
        assert.match(one.text, /Вид шприцев — 5 мл/u)
        assert.equal(
          one.history.filter(
            (h) => h.speaker === 'applicant' && h.text?.includes('Количество — 80'),
          ).length,
          1,
        )
        await assert.rejects(
          submitManualForm(me, ref, { ...payload, answers: { Количество: '5' } }),
          /другой формы/,
        )
        decide('dispatcher', ticket.id, 'Уточнение', 'В каком кабинете нужны расходники?')
        const next = await manualFormOptions(me, ref)
        assert.equal(next.form, null)
        await assert.rejects(submitManualForm(me, ref, { ...payload, requestId: 'stale' }))
        const response = await submitManualForm(
          me,
          ref,
          plain(next.revision, 'answer', 'Кабинет 9.'),
        )
        assert.equal(response.status, 'review')
        assert.equal(
          response.history.filter((h) => h.speaker === 'applicant' && h.text === 'Кабинет 9.')
            .length,
          1,
        )
      } finally {
        process.env.KNOWLEDGE_URL = url
      }
    },
  )

  await t.test(
    'Автор не подставляет опубликованную карточку в чат и не переписывает назначение после перехвата',
    async () => {
      const chat = newChat(me)
      await say(me, chat.id, 'Раньше написал про склад. Нужны шприцы 2.5 мл.', 'saved')
      const ref: FormTarget = { kind: 'chat', id: chat.id }
      const opts = await manualFormOptions(me, ref)
      assert.equal(opts.form, null)
      const submitted = plain(opts.revision, 'handoff', 'Текст сохранён')
      const published = await getKnowledge('syringes')
      await assert.rejects(
        submitManualForm(me, ref, {
          ...submitted,
          text: '',
          templateId: published.id,
          templateVersion: published.version,
          answers: { [published.fields[0]]: '3' },
        }),
      )
      const fromChat = await submitManualForm(me, ref, submitted)
      assert.equal(fromChat.id, chat.number)
      assert.equal(fromChat.phase, 'manual_review')
      assert.match(fromChat.text, /Раньше написал про склад\.[\s\S]*Текст сохранён/u)
      assert.equal(fromChat.chatMessages.filter((m) => m.role === 'user').length, 2)
      assert.equal(getChat(me, chat.id).pending, null)
      assert.equal((await submitManualForm(me, ref, submitted)).id, fromChat.id)

      const raced = newChat(me)
      await say(me, raced.id, 'Уже сохранено', 'saved')
      const target: FormTarget = { kind: 'chat', id: raced.id }
      const before = await manualFormOptions(me, target)
      const claimed = takeOverChat('dispatcher', raced.id)
      const routed = decide('dispatcher', claimed.id, 'Эксплуатация', 'Проверено')
      await assert.rejects(
        submitManualForm(me, target, {
          ...plain(before.revision, 'race', 'Из старой вкладки'),
          requestedService: 'ИТ',
        }),
        /уже передан/,
      )
      assert.deepEqual(ticketDetail(me, claimed.id), routed)
      assert.equal(routed.requestedService, null)
    },
  )
})
