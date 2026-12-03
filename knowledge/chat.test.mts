import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { newChat, say, getChat, resumePendingChat } from '../src/chat.ts'
import { verifyKnowledge, listKnowledge, type KnowledgeContext } from '../src/knowledge-client.ts'
import { getDb } from '../src/engine/db.ts'
import { knowledgeActivity } from '../src/engine/knowledge-activity.ts'
import { setSettings } from '../src/engine/telemetry.ts'
import { createKnowledgeServer } from './server.mjs'
import { checkInput, checkOutput } from '../agent/contract.mjs'

test('Два чата, выбор и смена формы, предложение до проверки, затем применение проверенной карточки', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'clinic-chatform-'))
  process.env.AGENT_MODE = 'pi'
  process.env.AGENT_KEY = 'only-test'
  process.env.KNOWLEDGE_KEY = 'only-test'
  process.env.PI_MODEL = 'gpt-6-luna'
  process.env.PI_THINKING = 'medium'
  process.env.DB_PATH = join(temp, 'app.sqlite')
  const servers: Server[] = []
  async function listen(s: Server) {
    servers.push(s)
    s.listen(0, '127.0.0.1')
    await once(s, 'listening')
    return 'http://127.0.0.1:' + (s.address() as AddressInfo).port
  }
  const novel = {
    title: 'Вывоз упаковки',
    description: 'Регулярный вывоз картонной упаковки.',
    fields: ['Место', 'Периодичность'],
  }
  const seen: KnowledgeContext[] = []
  const mockFailures: unknown[] = []
  try {
    const knowledgeService = createKnowledgeServer({
      dir: join(temp, 'knowledge'),
      key: 'only-test',
    })
    let failDeliveryOnce = true
    process.env.KNOWLEDGE_URL = await listen(
      createServer((req, res) => {
        if (failDeliveryOnce && req.method === 'POST' && req.url === '/cards') {
          failDeliveryOnce = false
          res.writeHead(503, { 'Content-Type': 'application/json' })
          res.end('{}')
        } else knowledgeService.emit('request', req, res)
      }),
    )
    process.env.AGENT_URL = await listen(
      createServer(async (req, res) => {
        try {
          const chunks = []
          for await (const part of req) chunks.push(part)
          const input = checkInput('chat', JSON.parse(Buffer.concat(chunks).toString()))
          const context = input.knowledge
          seen.push(context)
          const latest = input.messages.at(-1).text
          const seed = context.cards.find((c: any) => c.id === 'syringes')
          const approved = context.cards.find((c: any) => c.title === novel.title)
          let templateId = null,
            proposal = null,
            missingFields: string[] = [],
            draft = null
          if (latest === 'Нужны шприцы') {
            templateId = seed.id
            missingFields = seed.fields
          } else if (latest === 'Вывоз упаковки') {
            if (approved) {
              templateId = approved.id
              missingFields = approved.fields
            } else {
              proposal = novel
              missingFields = novel.fields
            }
          } else if (latest === 'Поправка: вывоз упаковки') {
            proposal = novel
            missingFields = novel.fields
          } else if (latest === 'Снять шаблон') {
            draft = 'Другая заявка.'
          } else {
            proposal = context.ownProposal
            draft = 'Вывоз картона из подсобки каждую неделю.'
          }
          const fieldAnswers =
            latest === 'Подсобка, каждую неделю'
              ? { Место: 'Подсобка', Периодичность: 'Каждую неделю' }
              : {}
          const result = checkOutput(
            'chat',
            JSON.stringify({
              reply: 'Синтетический ответ',
              title: 'Тест',
              templateId,
              missingFields,
              draft,
              proposal,
              fieldAnswers,
              fieldErrors: {},
            }),
            context,
          )
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              ...result,
              provider: 'openai-codex',
              model: 'gpt-6-luna',
              thinking: 'medium',
            }),
          )
        } catch (error) {
          mockFailures.push(error)
          res
            .writeHead(500, { 'Content-Type': 'application/json' })
            .end(JSON.stringify({ code: 'INVALID_MODEL_OUTPUT' }))
        }
      }),
    )
    const id = newChat('admin_mhc').id
    const syr = await say('admin_mhc', id, 'Нужны шприцы', 'one')
    assert.deepEqual(mockFailures, [])
    assert.equal(syr.template?.id, 'syringes')
    assert.equal(syr.template?.missingFields.length, 3)
    const changed = await say('admin_mhc', id, 'Поправка: вывоз упаковки', 'two')
    assert.equal(changed.template?.status, 'proposed')
    assert.deepEqual(changed.template?.missingFields, novel.fields)
    assert.equal(changed.draft, null)
    assert.match(knowledgeActivity(id).at(-1)?.note ?? '', /не подтвердила приём/)
    getDb().prepare('UPDATE knowledge_outbox SET retry_at=0').run()
    assert.equal(await resumePendingChat(), true)
    const own = await say('admin_mhc', id, 'Подсобка, каждую неделю', 'three')
    assert.deepEqual(seen.at(-1)?.ownProposal, novel)
    assert.ok(own.draft)
    await say('admin_mhc', id, 'Снять шаблон', 'four')
    const events = knowledgeActivity(id)
    assert.equal(events.filter((e) => e.note.startsWith('Прочитан INDEX.md')).length, 4)
    assert.ok(events.some((e) => e.note.startsWith('Выбран проверенный шаблон')))
    assert.ok(events.some((e) => e.note.startsWith('Вместо «') && e.note.includes(novel.title)))
    assert.equal(events.filter((e) => e.note.includes('поставлено в очередь')).length, 1)
    assert.equal(
      events.filter(
        (e) => e.note.includes('подтвердила приём') && !e.note.includes('не подтвердила'),
      ).length,
      1,
    )
    assert.match(events.at(-1)?.note ?? '', /Снят ранее выбранный шаблон/)
    assert.ok(events.every((e) => new Date(e.at).toISOString() === e.at))
    assert.deepEqual(knowledgeActivity(null), [])
    const other = newChat('admin_child').id
    const pending = await say('admin_child', other, 'Вывоз упаковки', 'one')
    assert.equal(pending.template?.status, 'proposed')
    assert.ok(!seen.at(-1)?.ownProposal)
    assert.ok(!seen.at(-1)?.cards.some((c) => c.title === novel.title))
    const proposed = (await listKnowledge()).filter((c) => c.title === novel.title)
    assert.equal(proposed.length, 1)
    await verifyKnowledge(proposed[0].id, proposed[0].version)
    const third = newChat('admin_rehab').id
    const pause = Date.now() + 60_000
    setSettings({ agentEnabled: false, agentPausedUntil: pause })
    const saved = await say('admin_rehab', third, 'Вывоз упаковки', 'one')
    assert.equal(saved.pending?.nextAttemptAt, new Date(pause).toISOString())
    assert.deepEqual(knowledgeActivity(third), [])
    setSettings({ agentEnabled: true })
    assert.equal(await resumePendingChat(), true)
    const approved = getChat('admin_rehab', third)
    assert.equal(approved.template?.id, proposed[0].id)
    assert.equal(approved.template?.status, 'verified')
    assert.equal(approved.messages.filter((m) => m.role === 'user').length, 1)
    assert.equal(approved.pending, null)
    assert.equal(knowledgeActivity(third).length, 2)
    assert.deepEqual(mockFailures, [])
  } finally {
    for (const s of servers) {
      const closed = once(s, 'close')
      s.close()
      s.closeAllConnections()
      await closed
    }
    getDb().close()
    await rm(temp, { recursive: true, force: true })
  }
})
