import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { getChat, newChat, say } from '../src/chat.ts'
import { setSettings } from '../src/engine/telemetry.ts'
import { submitManualForm } from '../src/manual-form.ts'

test('handoff reconciles an uncertain say by its opaque key in either commit order', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'xxi-reconcile-'))
  process.env.DB_PATH = join(dir, 'tickets.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  setSettings({ agentEnabled: false, agentPausedUntil: Date.now() + 60000 })
  const actor = 'admin_mhc'
  const body = 'Нужен ремонт'
  const key = ' turn '
  const submit = (
    id: string,
    previousMessageId: string,
    text = body,
    kind: 'ticket' | 'chat' = 'chat',
  ) =>
    submitManualForm(
      actor,
      { kind, id },
      {
        requestId: id,
        revision: 'chat:' + id,
        templateId: null,
        templateVersion: null,
        answers: {},
        requestedService: 'ИТ',
        text,
        previousMessageId,
      },
    )
  const messages = (id: string) =>
    getChat(actor, id)
      .messages.filter((m) => m.role === 'user')
      .map((m) => [m.messageId, m.text, m.recipient])

  const first = newChat(actor).id
  for (const invalid of ['', '   ', 'x'.repeat(257), '\0'])
    await assert.rejects(submit(first, invalid), { status: 400 })
  await assert.rejects(submit(first, key, body, 'ticket'), { status: 400 })
  await say(actor, first, ' ' + body, key)
  await assert.rejects(submit(first, key, 'Другой текст'), { status: 409 })
  assert.equal(getChat(actor, first).pending?.messageId, key)
  const ticket = await submit(first, key, body + ' ')
  assert.deepEqual(messages(first), [[key, body, 'agent']])
  assert.equal(getChat(actor, first).pending, null)
  assert.deepEqual(await submit(first, key), ticket)
  await assert.rejects(submit(first, key.trim()), { status: 409 })

  // Identical text at a different key is another turn, not an acknowledgement.
  const second = newChat(actor).id
  await say(actor, second, body, 'earlier')
  const handoff = await submit(second, key)
  const late = await say(actor, second, body, key)
  assert.equal(late.ticketId, handoff.id)
  assert.deepEqual(messages(second), [
    ['earlier', body, 'agent'],
    [key, body, 'dispatcher'],
  ])
  assert.equal(late.author, actor)
  assert.deepEqual(handoff.chatMessages, late.messages)
  assert.ok(
    late.messages.filter((m) => m.role === 'assistant').every((m) => m.recipient === 'applicant'),
  )
  assert.ok(late.messages.filter((m) => m.role === 'assistant').every((m) => !('messageId' in m)))
  await assert.rejects(say(actor, second, 'Изменено', key), { status: 409 })
  assert.deepEqual(await submit(second, key), handoff)
})
